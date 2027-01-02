import vm from 'node:vm';
import { buildRecoveryUrl, clientBucket, parseAttribution, parseBeacon } from '@desvio/core';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildSnippet, MAX_BYTES, type SnippetOptions } from '../src/build';
import { LOCK_SOURCE } from '../src/lock-source.generated';

const OPTS: SnippetOptions = {
  edge: 'https://edge.exemplo.com',
  go: 'https://rec.exemplo.com/lp',
  pct: 100,
  v: 3,
  ownHosts: ['meusite.com.br', 'outro-site.com'],
};
const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

interface Page {
  host?: string;
  ua?: string;
  search?: string;
  referrer?: string;
  sw?: number;
  now?: number;
  store?: Map<string, string>;
  storageThrows?: boolean;
  hidden?: boolean;
  beacon?: 'ok' | 'missing' | 'throws';
}

function load(opts: SnippetOptions, page: Page = {}) {
  const store = page.store ?? new Map<string, string>();
  const beacons: Array<{ url: string; body: string }> = [];
  const replaced: string[] = [];
  const timers: Array<{ cb: () => void; ms: number }> = [];
  let rafCalls = 0;
  const navigator: Record<string, unknown> = { userAgent: page.ua ?? CHROME };
  if (page.beacon === 'throws') {
    navigator['sendBeacon'] = () => {
      throw new Error('boom');
    };
  } else if (page.beacon !== 'missing') {
    navigator['sendBeacon'] = (url: string, body: string) => (beacons.push({ url, body }), true);
  }
  const sandbox = {
    window: {},
    navigator,
    URLSearchParams,
    setTimeout: (cb: () => void, ms: number) => void timers.push({ cb, ms }),
    location: {
      hostname: page.host ?? 'clone.io',
      search: page.search ?? '?utm_source=fb&fbclid=F',
      replace: (u: string) => void replaced.push(u),
    },
    document: { referrer: page.referrer ?? '', visibilityState: page.hidden ? 'hidden' : 'visible' },
    screen: { width: page.sw ?? 390 },
    localStorage: {
      getItem: (k: string) => {
        if (page.storageThrows) throw new Error('blocked');
        return store.get(k) ?? null;
      },
      setItem: (k: string, v: string) => {
        if (page.storageThrows) throw new Error('blocked');
        store.set(k, v);
      },
    },
    // rAF real não dispara em aba oculta; aqui só dispara se visível.
    requestAnimationFrame: (cb: () => void) => {
      rafCalls++;
      if (!page.hidden) cb();
    },
    Date: { now: () => page.now ?? 1_800_000_000_000 },
  };
  vm.runInNewContext(buildSnippet(opts).code, sandbox);
  /** dispara os timers pendentes (o navegador faria isso, oculta ou não) */
  const flush = () => timers.splice(0).forEach((t) => t.cb());
  return { beacons, replaced, store, timers, flush, rafCalls: () => rafCalls };
}

describe('PAUSED no build', () => {
  const ret = (opts: SnippetOptions) => {
    const store = new Map<string, string>([['dv', String(1_800_000_000_000 - 60_000)]]); // já visto: é retorno
    return load(opts, { store });
  };
  it('com PAUSED o retorno NÃO redireciona (só avisa o edge, d=0)', () => {
    const r = ret({ ...OPTS, pct: 100, paused: true });
    r.flush();
    expect(r.replaced).toHaveLength(0);
    expect(JSON.parse(r.beacons[0]!.body)).toMatchObject({ r: 1, d: 0 });
  });
  it('sem PAUSED o mesmo retorno redireciona (controle)', () => {
    const r = ret({ ...OPTS, pct: 100 });
    r.flush();
    expect(r.replaced).toHaveLength(1);
  });
  it('continua dentro do limite de bytes', () => {
    expect(buildSnippet({ ...OPTS, paused: true }).bytes).toBeLessThanOrEqual(MAX_BYTES);
  });
});

describe('build', () => {
  it('a fonte embutida está em dia com lock.ts (rode npm run gen -w packages/snippet)', () => {
    expect(LOCK_SOURCE).toBe(readFileSync(new URL('../src/lock.ts', import.meta.url), 'utf8'));
  });

  it('cabe em 1400 bytes', () => {
    const b = buildSnippet(OPTS);
    expect(b.bytes).toBeLessThanOrEqual(MAX_BYTES);
    expect(b.tag.startsWith('<script>')).toBe(true);
  });

  it('valida as opções', () => {
    expect(() => buildSnippet({ ...OPTS, edge: '/o' })).toThrow();
    expect(() => buildSnippet({ ...OPTS, edge: 'https://edge.exemplo.com/' })).toThrow();
    expect(() => buildSnippet({ ...OPTS, go: 'https://rec.exemplo.com/lp?x=1' })).toThrow();
    expect(() => buildSnippet({ ...OPTS, pct: 101 })).toThrow();
    expect(() => buildSnippet({ ...OPTS, v: 0 })).toThrow();
    expect(() => buildSnippet({ ...OPTS, ownHosts: [] })).toThrow();
  });
});

describe('snippet: não polui a página', () => {
  it('nenhuma variável ou função global além de window.__d (o esbuild içava OWN para `var` global)', () => {
    const globals: Record<string, unknown> = {};
    const sandbox = {
      window: {},
      navigator: { userAgent: CHROME, sendBeacon: () => true },
      URLSearchParams,
      setTimeout: () => undefined,
      location: { hostname: 'clone.io', search: '', replace: () => undefined },
      document: { referrer: '' },
      screen: { width: 390 },
      localStorage: { getItem: () => null, setItem: () => undefined },
      Date: { now: () => 1 },
      ...globals,
    };
    const before = new Set(Object.keys(sandbox));
    vm.runInNewContext(buildSnippet(OPTS).code, sandbox);
    const added = Object.keys(sandbox).filter((k) => !before.has(k));
    expect(added).toEqual([]);
    expect(Object.keys(sandbox.window)).toEqual(['__d']);
  });

  it('o código gerado não tem declaração fora da função autoexecutável', () => {
    const { code } = buildSnippet(OPTS);
    expect(code.startsWith('(()=>{') || code.startsWith('(function')).toBe(true);
    expect(code.trimEnd().endsWith('})();')).toBe(true);
  });
});

describe('snippet: marcador localStorage', () => {
  it('1º carregamento no clone: beacon com r=0, SEM redirect, grava só o instante', () => {
    const { beacons, replaced, store } = load(OPTS);
    expect(replaced).toEqual([]);
    expect(beacons).toHaveLength(1);
    expect(JSON.parse(beacons[0]!.body)).toMatchObject({ r: 0, d: 0 }); // 1º hit: d=0 mesmo com b < PCT
    expect([...store.keys()]).toEqual(['dv']);
    expect(store.get('dv')).toBe('1800000000000'); // timestamp, nunca a decisão
  });

  it('2º carregamento (marcador existente): r=1 e redirect para GO + search', () => {
    const store = new Map<string, string>();
    load(OPTS, { store });
    const second = load(OPTS, { store, now: 1_800_000_000_000 + 60_000 });
    expect(JSON.parse(second.beacons[0]!.body)).toMatchObject({ r: 1, d: 1 });
    second.flush();
    expect(second.replaced).toHaveLength(1);
    const u = new URL(second.replaced[0]!);
    expect(u.origin + u.pathname).toBe('https://rec.exemplo.com/lp');
    expect([...u.searchParams.keys()]).toEqual(['utm_source', 'fbclid', 'rcid']);
  });

  it('d = r && b < PCT: retorno com bucket FORA do PCT dá d=0 e não redireciona', () => {
    const store = new Map<string, string>();
    const off = { ...OPTS, pct: 0 };
    load(off, { store });
    const second = load(off, { store, now: 1_800_000_000_000 + 60_000 });
    expect(JSON.parse(second.beacons[0]!.body)).toMatchObject({ r: 1, d: 0 });
    second.flush();
    expect(second.replaced).toEqual([]);
  });

  it('1º hit com PCT 100: d=0 mesmo com bucket dentro do PCT', () => {
    expect(JSON.parse(load({ ...OPTS, pct: 100 }).beacons[0]!.body)).toMatchObject({ r: 0, d: 0 });
  });

  it('marcador expirado (24h) conta como 1º hit de novo', () => {
    const store = new Map([['dv', '1800000000000']]);
    const r = load(OPTS, { store, now: 1_800_000_000_000 + 86_400_001 });
    r.flush();
    expect(r.replaced).toEqual([]);
    expect(JSON.parse(r.beacons[0]!.body).r).toBe(0);
    expect(store.get('dv')).toBe(String(1_800_000_000_000 + 86_400_001));
  });

  it('retorno não renova a janela', () => {
    const store = new Map([['dv', '1800000000000']]);
    load(OPTS, { store, now: 1_800_000_000_000 + 1000 });
    expect(store.get('dv')).toBe('1800000000000');
  });

  it('relógio voltou (marcador no futuro): não conta como retorno', () => {
    const store = new Map([['dv', '1900000000000']]);
    const r = load(OPTS, { store });
    r.flush();
    expect(r.replaced).toEqual([]);
  });

  it('storage bloqueado: beacon sai, nunca redireciona', () => {
    const r = load(OPTS, { storageThrows: true });
    r.flush();
    expect(r.replaced).toEqual([]);
    expect(r.beacons).toHaveLength(1);
  });

  it('PCT=0: retorno não redireciona e d=0', () => {
    const store = new Map([['dv', '1800000000000']]);
    const r = load({ ...OPTS, pct: 0 }, { store, now: 1_800_000_000_000 + 1000 });
    r.flush();
    expect(r.replaced).toEqual([]);
    expect(JSON.parse(r.beacons[0]!.body)).toMatchObject({ r: 1, d: 0 });
  });

  it('bucket acima do PCT: retorno não redireciona', () => {
    const b = clientBucket(CHROME, TZ, 390);
    const store = new Map([['dv', '1800000000000']]);
    const r = load({ ...OPTS, pct: b }, { store, now: 1_800_000_000_000 + 1000 }); // b < pct é falso
    r.flush();
    expect(r.replaced).toEqual([]);
  });
});

describe('snippet: redirect', () => {
  const RET = { store: new Map([['dv', '1800000000000']]), now: 1_800_000_000_000 + 1000 };
  const ret = (page: Page = {}) => load(OPTS, { ...page, store: new Map(RET.store), now: RET.now });

  it('5. aba oculta: usa setTimeout(…, 0), nunca rAF, e o replace acontece', () => {
    const r = ret({ hidden: true });
    expect(r.rafCalls()).toBe(0);
    expect(r.timers).toHaveLength(1);
    expect(r.timers[0]!.ms).toBe(0);
    expect(r.replaced).toEqual([]); // ainda não: só no timer
    r.flush();
    expect(r.replaced).toHaveLength(1);
  });

  it('6. query suja: só os cinco, na ordem, rcid por último; igual ao params.ts do core', () => {
    const dirty =
      '?email=a%40b.com&ttclid=T&evil=%3Cscript%3E&gclid=&utm_campaign=c%20x&rcid=forjado&fbclid=F%26&utm_source=fb&utm_source=dup#x';
    const r = ret({ search: dirty });
    r.flush();
    const u = new URL(r.replaced[0]!);
    expect([...u.searchParams.keys()]).toEqual(['utm_source', 'utm_campaign', 'fbclid', 'gclid', 'ttclid', 'rcid']);
    expect(u.searchParams.get('utm_source')).toBe('fb');
    expect(u.searchParams.get('utm_campaign')).toBe('c x');
    expect(u.searchParams.get('fbclid')).toBe('F&');
    expect(u.searchParams.get('gclid')).toBe('');
    expect(u.searchParams.get('rcid')).toMatch(/^rc_[0-9a-z]+$/);
    expect(u.searchParams.get('rcid')).not.toBe('forjado');
    expect(r.replaced[0]).not.toMatch(/email|evil|script|dup/);
    // mesma saída do params.ts, dado o mesmo rcid. O core soma o contador de saltos (dvr) no 302; o snippet não o carrega.
    expect(r.replaced[0]).toBe(buildRecoveryUrl(OPTS.go, dirty, u.searchParams.get('rcid')!).replace('&dvr=1', ''));
  });

  it('6. sem parâmetros de campanha: só rcid', () => {
    const r = ret({ search: '?foo=1' });
    r.flush();
    expect([...new URL(r.replaced[0]!).searchParams.keys()]).toEqual(['rcid']);
  });

  it('7. sendBeacon ausente: o replace roda mesmo assim', () => {
    const r = ret({ beacon: 'missing' });
    r.flush();
    expect(r.beacons).toHaveLength(0);
    expect(r.replaced).toHaveLength(1);
  });

  it('7. sendBeacon lançando: o replace roda mesmo assim', () => {
    const r = ret({ beacon: 'throws' });
    r.flush();
    expect(r.replaced).toHaveLength(1);
  });

  it('ordem: marcador → beacon → redirect agendado', () => {
    const order: string[] = [];
    const store = new Map<string, string>();
    const sandbox = {
      window: {},
      navigator: { userAgent: CHROME, sendBeacon: () => (order.push('beacon'), true) },
      URLSearchParams,
      setTimeout: () => void order.push('redirect'),
      location: { hostname: 'clone.io', search: '', replace: () => undefined },
      document: { referrer: '' },
      screen: { width: 390 },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => (order.push('marker'), void store.set(k, v)),
      },
      Date: { now: () => 1_800_000_000_000 },
    };
    // 1º hit: marcador + beacon, sem redirect
    vm.runInNewContext(buildSnippet(OPTS).code, sandbox);
    expect(order).toEqual(['marker', 'beacon']);
    // retorno: beacon e depois redirect
    order.length = 0;
    sandbox.window = {};
    sandbox.Date = { now: () => 1_800_000_000_000 + 1000 };
    vm.runInNewContext(buildSnippet(OPTS).code, sandbox);
    expect(order).toEqual(['beacon', 'redirect']);
  });
});

describe('snippet: quem não participa', () => {
  it('domínio próprio, www e subdomínio: nada acontece', () => {
    for (const host of ['meusite.com.br', 'www.meusite.com.br', 'blog.meusite.com.br', 'outro-site.com']) {
      const r = load(OPTS, { host });
      expect(r.beacons).toHaveLength(0);
      expect(r.replaced).toEqual([]);
      expect(r.store.size).toBe(0);
    }
  });

  it('sufixo enganoso não é próprio', () => {
    expect(load(OPTS, { host: 'evilmeusite.com.br' }).beacons).toHaveLength(1);
  });

  it('crawlers de plataforma: nada acontece', () => {
    for (const ua of ['facebookexternalhit/1.1', 'Mozilla/5.0 (compatible; Googlebot/2.1)', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'Facebot']) {
      const r = load(OPTS, { ua });
      expect(r.beacons).toHaveLength(0);
      expect(r.replaced).toEqual([]);
    }
  });

  it('referer da biblioteca com browser humano NÃO isenta (entra no ledger)', () => {
    const r = load(OPTS, { referrer: 'https://www.facebook.com/ads/library/?id=1' });
    expect(r.beacons).toHaveLength(1);
  });

  it('roda uma vez por janela (guarda __d)', () => {
    const w: Record<string, unknown> = {};
    const beacons: string[] = [];
    const sandbox = {
      window: w,
      navigator: { userAgent: CHROME, sendBeacon: (_u: string, b: string) => (beacons.push(b), true) },
      location: { hostname: 'clone.io', search: '', replace: () => undefined },
      document: { referrer: '' },
      screen: { width: 390 },
      localStorage: { getItem: () => null, setItem: () => undefined },
      URLSearchParams,
      setTimeout: () => undefined,
      Date: { now: () => 1 },
    };
    const code = buildSnippet(OPTS).code;
    vm.runInNewContext(code, sandbox);
    vm.runInNewContext(code, sandbox);
    expect(beacons).toHaveLength(1);
  });
});

describe('snippet: contrato com o core', () => {
  it('beacon é absoluto, passa em parseBeacon e o b bate com clientBucket', () => {
    const { beacons } = load(OPTS, { sw: 1920 });
    expect(beacons[0]!.url).toBe('https://edge.exemplo.com/o');
    const parsed = parseBeacon(beacons[0]!.body, { minVersion: 3, ownHosts: ['meusite.com.br'] });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.beacon).toMatchObject({ v: 3, host: 'clone.io', sw: 1920, tz: TZ, r: 0 });
    expect(parsed.beacon.b).toBe(clientBucket(CHROME, TZ, 1920));
  });

  it('atr é a query FILTRADA (cinco parâmetros + rcid), nunca a search crua', () => {
    const r = load(OPTS, { search: '?email=a%40b.com&evil=1&utm_source=fb&fbclid=F&x=' + 'a'.repeat(500) });
    const body = JSON.parse(r.beacons[0]!.body);
    const atr = new URLSearchParams(body.atr);
    expect([...atr.keys()]).toEqual(['utm_source', 'fbclid', 'rcid']);
    expect(body.atr).not.toMatch(/email|evil|aaaa/);
    expect(atr.get('rcid')).toBe(body.rc);
  });

  it('atr é cortado em 300 e utm_source gigante não derruba o beacon; o rc chega inteiro', () => {
    const r = load(OPTS, { search: '?utm_source=' + 'a'.repeat(5000) + '&fbclid=F' });
    const text = r.beacons[0]!.body;
    expect(text.length).toBeLessThan(2048);
    const body = JSON.parse(text);
    expect(body.atr.length).toBeLessThanOrEqual(300);
    expect(body.rc).toMatch(/^rc_[0-9a-z]{3,40}$/);
    const parsed = parseBeacon(text, { minVersion: 3, ownHosts: ['meusite.com.br'] });
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.beacon.rc).toBe(body.rc);
    expect(parsed.ok && parsed.beacon.stale).toBe(false);
  });

  it('1. rc vai no beacon e é o MESMO rcid do redirect; atr = query do redirect', () => {
    const store = new Map([['dv', '1800000000000']]);
    const r = load(OPTS, { store, now: 1_800_000_000_000 + 1000, search: '?utm_source=fb&gclid=G' });
    r.flush();
    const body = JSON.parse(r.beacons[0]!.body);
    expect(body.rc).toMatch(/^rc_[0-9a-z]+$/);
    const url = new URL(r.replaced[0]!);
    expect(url.searchParams.get('rcid')).toBe(body.rc);
    expect(url.search.slice(1)).toBe(body.atr); // curto: atr não foi cortado
  });

  it('rcid existe já no 1º hit (beacon sem redirect) e muda a cada carregamento', () => {
    const a = load(OPTS);
    const b = load(OPTS);
    expect(JSON.parse(a.beacons[0]!.body).rc).toMatch(/^rc_/);
    expect(JSON.parse(a.beacons[0]!.body).rc).not.toBe(JSON.parse(b.beacons[0]!.body).rc);
  });

  it('o beacon do snippet passa em parseBeacon, com rc e atr validados', () => {
    const r = load(OPTS, { search: '?utm_source=fb&ttclid=T' });
    const parsed = parseBeacon(r.beacons[0]!.body, { minVersion: 3, ownHosts: ['meusite.com.br'] });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.beacon.rc).toMatch(/^rc_/);
    expect(parseAttribution(parsed.beacon.atr)).toEqual({ utm_source: 'fb', ttclid: 'T' });
  });
});

describe('guard de clone: escudo anti-IA no domínio próprio', () => {
  const GUARD: SnippetOptions = { edge: 'https://edge.exemplo.com', camp: 'oferta-x', v: 3, ownHosts: ['meusite.com.br'] };

  function run(page: { host?: string; ua?: string; webdriver?: boolean; readyState?: string } = {}) {
    const listeners: Array<() => void> = [];
    const beacons: string[] = [];
    const sent: string[] = [];
    const replaced: string[] = [];
    const doc = { referrer: '', readyState: page.readyState ?? 'loading', documentElement: { innerHTML: 'ORIGINAL' } };
    const sandbox = {
      window: {},
      navigator: {
        userAgent: page.ua ?? CHROME,
        webdriver: page.webdriver === true,
        sendBeacon: (_u: string, b: string) => (beacons.push(b), true),
      },
      location: { hostname: page.host ?? 'meusite.com.br', search: '', replace: (u: string) => void replaced.push(u) },
      document: doc,
      screen: { width: 1920 },
      localStorage: { getItem: () => null, setItem: () => undefined },
      URLSearchParams,
      XMLHttpRequest: class {
        open() {}
        setRequestHeader() {}
        send(body: string) {
          sent.push(body);
        }
      },
      setTimeout: () => undefined,
      addEventListener: (ev: string, cb: () => void) => {
        if (ev === 'DOMContentLoaded') listeners.push(cb);
      },
      Date: { now: () => 1_800_000_000_000 },
    };
    vm.runInNewContext(buildSnippet(GUARD).code, sandbox);
    const domReady = () => listeners.splice(0).forEach((cb) => cb());
    return { doc, beacons, sent, replaced, domReady };
  }

  it('pessoa normal no seu domínio continua vendo a página inteira, sem aviso ao edge', () => {
    const r = run();
    r.domReady();
    expect(r.doc.documentElement.innerHTML).toBe('ORIGINAL');
    expect(r.beacons).toEqual([]);
    expect(r.replaced).toEqual([]);
  });

  it('www e subdomínio do seu domínio também contam como seus', () => {
    for (const host of ['www.meusite.com.br', 'blog.meusite.com.br']) {
      const r = run({ host, webdriver: true });
      r.domReady();
      expect(r.doc.documentElement.innerHTML, host).toContain('Conteúdo protegido');
    }
  });

  it('navegador controlado por programa (webdriver) recebe o aviso no lugar da página', () => {
    const r = run({ webdriver: true });
    expect(r.doc.documentElement.innerHTML).toBe('ORIGINAL'); // ainda carregando: espera o HTML chegar
    r.domReady();
    expect(r.doc.documentElement.innerHTML).toContain('Conteúdo protegido');
    expect(r.beacons).toEqual([]);
  });

  it('navegador headless e agentes de IA são bloqueados pelo navegador', () => {
    const uas = [
      CHROME.replace('Chrome/124', 'HeadlessChrome/124'),
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/124.0.0.0 Safari/537.36',
      'Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)',
      'Mozilla/5.0 (compatible; Claude-User/1.0)',
      'Mozilla/5.0 (compatible; Perplexity-User/1.0)',
      'Google-Gemini-CLI/0.1',
      'Mozilla/5.0 (compatible; Cursor/0.50)',
      'Mozilla/5.0 (compatible; FirecrawlAgent/1.0)',
    ];
    for (const ua of uas) {
      const r = run({ ua });
      r.domReady();
      expect(r.doc.documentElement.innerHTML, ua).toContain('Conteúdo protegido');
    }
  });

  it('script injetado depois de a página carregar bloqueia na hora', () => {
    const r = run({ webdriver: true, readyState: 'complete' });
    expect(r.doc.documentElement.innerHTML).toContain('Conteúdo protegido');
  });

  it('num clone (host estranho) o escudo não troca a página: o guard normal avisa o edge', () => {
    const r = run({ host: 'clone.io' });
    r.domReady();
    expect(r.doc.documentElement.innerHTML).toBe('ORIGINAL');
    expect(r.sent).toHaveLength(1);
    expect(JSON.parse(r.sent[0]!)).toMatchObject({ c: 'oferta-x', host: 'clone.io' });
  });
});
