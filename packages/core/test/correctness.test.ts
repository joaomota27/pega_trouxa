import { describe, expect, it } from 'vitest';
import {
  AI_CRAWLERS,
  aiBlock,
  allocate,
  clientBucket,
  decide,
  FailingLedger,
  detectAiCrawler,
  inputHash,
  isAdLibraryReferer,
  isCrawlerUa,
  normalize,
  PLATFORM_UA,
  isOwnHost,
  makeRcid,
  RCID_RE,
  LedgerError,
  MemoryLedger,
  replay,
  serverBucket,
  spinKey,
  YieldingLedger,
  type AllocationConfig,
  type Ledger,
} from '../src';
import { BROWSER_HEADERS, cfg, req } from './helpers';

const A: AllocationConfig = { paused: false, globalPct: 100, epoch: 1, hourlyCap: 1000, ttlSec: 86400 };
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const HOUR = 3600 * 1000;
const alloc = (fp: string, l: Ledger, cfg: AllocationConfig = A, nowMs = NOW) =>
  allocate({ fp, nowMs, origin: 'clone' }, cfg, l);

/** Ledger que conta chamadas. */
function spy() {
  const inner = new MemoryLedger();
  const calls = { touch: 0, incr: 0 };
  const l: Ledger = {
    touch: (fp, ttl) => (calls.touch++, inner.touch(fp, ttl)),
    incr: (k, ttl) => (calls.incr++, inner.incr(k, ttl)),
  };
  return { l, calls, inner };
}

describe('1. referer da biblioteca só allowlista com corroboração', () => {
  const REF = { referer: 'https://www.facebook.com/ads/library/?id=123' };

  it('(a) UA de browser + referer: NÃO é allowlist; é first_hit e grava o ledger', async () => {
    const { l, calls } = spy();
    const r = await decide(req({ headers: REF }), cfg(), l);
    expect(r.reason).toBe('first_hit');
    expect(r.rule).not.toMatch(/^platform/);
    expect(calls.touch).toBe(1);
  });

  it('(b) segundo hit do mesmo humano => ENCAMINHAR', async () => {
    const l = new MemoryLedger();
    await decide(req({ headers: REF }), cfg(), l);
    const r = await decide(req({ requestId: 'r2', headers: REF }), cfg(), l);
    expect(r.decision).toBe('ENCAMINHAR');
  });

  it('(c) facebookexternalhit + referer => allowlist platform_referer', async () => {
    const { l, calls } = spy();
    const r = await decide(req({ headers: { ...REF, 'user-agent': 'facebookexternalhit/1.1' } }), cfg(), l);
    expect(r.reason).toBe('allowlist');
    expect(r.rule).toBe('platform_referer');
    expect(calls.touch).toBe(0);
  });

  it('referer + ASN da Meta também corrobora', async () => {
    const r = await decide(req({ asn: 32934, headers: REF }), cfg(), new MemoryLedger());
    expect(r.rule).toBe('platform_referer');
  });
});

describe('4. isAdLibraryReferer host-only', () => {
  it('só o host conta; caminho não importa', () => {
    expect(isAdLibraryReferer('https://www.facebook.com/')).toBe(true);
    expect(isAdLibraryReferer('https://facebook.com/qualquer/coisa')).toBe(true);
    expect(isAdLibraryReferer('https://l.facebook.com/l.php?u=x')).toBe(true);
    expect(isAdLibraryReferer('https://www.facebook.com/ads/library/?id=1')).toBe(true);
  });
  it('hosts parecidos, caminho forjado e lixo não contam', () => {
    expect(isAdLibraryReferer('https://facebook.com.evil.io/')).toBe(false);
    expect(isAdLibraryReferer('https://notfacebook.com/')).toBe(false);
    expect(isAdLibraryReferer('https://evil.io/facebook.com/ads')).toBe(false);
    expect(isAdLibraryReferer('https://evil.io/?r=facebook.com')).toBe(false);
    expect(isAdLibraryReferer('nao-e-url')).toBe(false);
    expect(isAdLibraryReferer(undefined)).toBe(false);
  });
  it('referer só do host Facebook + browser comum continua sem allowlist', async () => {
    const r = await decide(
      req({ headers: { referer: 'https://www.facebook.com/' } }),
      cfg(),
      new MemoryLedger(),
    );
    expect(r.reason).toBe('first_hit');
  });
});

describe('2. LedgerError tipado', () => {
  it('código vai para obs; LEDGER_TIMEOUT e LEDGER_DOWN são distintos', async () => {
    const down = await decide(req(), cfg(), new FailingLedger('LEDGER_DOWN'));
    const slow = await decide(req(), cfg(), new FailingLedger('LEDGER_TIMEOUT'));
    expect(down.obs.error).toBe('LEDGER_DOWN');
    expect(slow.obs.error).toBe('LEDGER_TIMEOUT');
    expect(down.decision).toBe('COMPLETA');
    expect(slow.reason).toBe('ledger_error');
  });

  it('erro que não é LedgerError propaga: não vira COMPLETA', async () => {
    const bug: Ledger = {
      touch: () => Promise.reject(new TypeError('bug no allocate')),
      incr: () => Promise.resolve(1),
    };
    await expect(decide(req(), cfg(), bug)).rejects.toThrow(TypeError);
    await expect(alloc('fp', bug)).rejects.toThrow('bug no allocate');
  });

  it('LedgerError carrega code e nome', () => {
    const e = new LedgerError('LEDGER_TIMEOUT');
    expect(e.code).toBe('LEDGER_TIMEOUT');
    expect(e.name).toBe('LedgerError');
    expect(e).toBeInstanceOf(Error);
  });
});

describe('3. inputHash detecta adulteração do log', () => {
  it('hash é estável e independe da ordem das chaves', async () => {
    const a = req();
    const b = { ...a, headers: Object.fromEntries(Object.entries(a.headers).reverse()) };
    expect(await inputHash(a)).toBe(await inputHash(b));
    expect(await inputHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('adulterar ip falha o replay, sem reexecutar', async () => {
    const input = req();
    const record = await decide(input, cfg(), new MemoryLedger());
    const res = await replay({ input: { ...input, ip: '198.51.100.99' }, record }, cfg());
    expect(res.ok).toBe(false);
    expect(res.record).toBeNull();
    expect(res.diff[0]).toMatch(/^inputHash/);
  });

  it('adulterar user-agent falha o replay', async () => {
    const input = req();
    const record = await decide(input, cfg(), new MemoryLedger());
    const forged = { ...input, headers: { ...input.headers, 'user-agent': 'facebookexternalhit/1.1' } };
    expect((await replay({ input: forged, record }, cfg())).ok).toBe(false);
  });

  it('entrada íntegra passa', async () => {
    const input = req();
    const record = await decide(input, cfg(), new MemoryLedger());
    expect((await replay({ input, record }, cfg())).ok).toBe(true);
  });
});

describe('4. record guarda host, path, search e location', () => {
  const QS = '?utm_source=fb&utm_campaign=c1&fbclid=F&gclid=G&ttclid=T';

  it('(a) ENCAMINHAR preserva as cinco atribuições, na ordem, com rcid no fim', async () => {
    const l = new MemoryLedger();
    await decide(req({ path: '/lp' + QS }), cfg(), l);
    const r = await decide(req({ requestId: 'abc', path: '/lp' + QS }), cfg(), l);
    expect(r.decision).toBe('ENCAMINHAR');
    expect(r.location).toBe(
      `https://rec.example/?utm_source=fb&utm_campaign=c1&fbclid=F&gclid=G&ttclid=T&dvr=1&rcid=${makeRcid(r.ts, 'abc')}`,
    );
  });

  it('ordem de saída é a canônica, mesmo com a entrada embaralhada', async () => {
    const l = new MemoryLedger();
    const shuffled = '/lp?ttclid=T&gclid=G&fbclid=F&utm_campaign=c1&utm_source=fb';
    await decide(req({ path: shuffled }), cfg(), l);
    const r = await decide(req({ requestId: 'abc', path: shuffled }), cfg(), l);
    expect(r.location).toBe(
      `https://rec.example/?utm_source=fb&utm_campaign=c1&fbclid=F&gclid=G&ttclid=T&dvr=1&rcid=${makeRcid(r.ts, 'abc')}`,
    );
  });

  it('(b) host, path e search gravados; location nula fora de ENCAMINHAR', async () => {
    const r = await decide(req({ host: 'clone.example', path: '/oferta/x?utm_source=fb' }), cfg(), new MemoryLedger());
    expect(r.decision).toBe('COMPLETA');
    expect(r).toMatchObject({ host: 'clone.example', path: '/oferta/x', search: '?utm_source=fb', location: null });
    const own = await decide(req({ host: 'meusite.com.br', path: '/' }), cfg(), new MemoryLedger());
    expect(own).toMatchObject({ path: '/', search: '', location: null });
  });

  it('replay confere location', async () => {
    const l = new MemoryLedger();
    const i1 = req({ path: '/lp' + QS });
    await decide(i1, cfg(), l);
    const i2 = req({ requestId: 'r2', path: '/lp' + QS });
    const record = await decide(i2, cfg(), l);
    expect((await replay({ input: i2, record: { ...record, location: 'https://evil.example/' } }, cfg())).ok).toBe(false);
    expect((await replay({ input: i2, record }, cfg())).ok).toBe(true);
  });
});

describe('5. isOwnHost normalizado', () => {
  it('maiúscula, porta e www', () => {
    const own = ['meusite.com.br'];
    expect(isOwnHost('MEUSITE.COM.BR:443', own)).toBe(true);
    expect(isOwnHost('www.meusite.com.br', own)).toBe(true);
    expect(isOwnHost('WWW.MeuSite.com.br:8443', own)).toBe(true);
    expect(isOwnHost('meusite.com.br.', own)).toBe(true);
  });
  it('lista com www e host sem www', () => {
    expect(isOwnHost('meusite.com.br', ['www.meusite.com.br'])).toBe(true);
  });
  it('não casa sufixo enganoso nem entrada vazia', () => {
    expect(isOwnHost('evilmeusite.com.br', ['meusite.com.br'])).toBe(false);
    expect(isOwnHost('', [''])).toBe(false);
  });
});

describe('6. FailingLedger único', () => {
  it('rejeita com LedgerError nos dois métodos', async () => {
    const f = new FailingLedger('LEDGER_TIMEOUT');
    await expect(f.touch()).rejects.toMatchObject({ code: 'LEDGER_TIMEOUT' });
    await expect(f.incr()).rejects.toBeInstanceOf(LedgerError);
  });
});

describe('vetores-ouro literais', () => {
  it('serverBucket', () => {
    expect(serverBucket('fpA', 1)).toBe(1);
    expect(serverBucket('fpA', 2)).toBe(28);
    expect(serverBucket('abc123', 1)).toBe(7);
    expect(serverBucket('abc123', 2)).toBe(37);
    expect(serverBucket('k7f3q9zz1', 1)).toBe(96);
    expect(serverBucket('k7f3q9zz1', 2)).toBe(30);
    expect(serverBucket('0', 1)).toBe(4);
    expect(serverBucket('a-very-long-fingerprint-value-0123456789', 1)).toBe(36);
  });

  it('clientBucket (conferido contra o hash de referência do snippet)', () => {
    const WIN =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
    const IOS =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
    expect(clientBucket(WIN, 'America/Sao_Paulo', 1920)).toBe(7);
    expect(clientBucket(IOS, 'America/Sao_Paulo', 390)).toBe(96);
    expect(clientBucket('', '', 0)).toBe(57);
    expect(clientBucket('ua', 'tz', 1)).toBe(86);
  });
});

describe('propriedades do bucket', () => {
  const fps = Array.from({ length: 5000 }, (_, i) => `fp-${i.toString(36)}-${(i * 2654435761) % 99991}`);

  it('0 <= bucket < 100 em 1000 amostras, inteiro', () => {
    for (const fp of fps.slice(0, 1000)) {
      const b = serverBucket(fp, 1);
      expect(Number.isInteger(b)).toBe(true);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThan(100);
    }
  });

  it('distribuição: 47-53% abaixo de 50 em 5000 amostras', () => {
    const below = fps.filter((fp) => serverBucket(fp, 1) < 50).length;
    expect(below / fps.length).toBeGreaterThanOrEqual(0.47);
    expect(below / fps.length).toBeLessThanOrEqual(0.53);
  });
});

describe('teto por hora', () => {
  const touchAll = async (l: Ledger, n: number, cfg: AllocationConfig, now = NOW) => {
    for (let i = 0; i < n; i++) await alloc(`fp${i}`, l, cfg, now);
  };

  it('rolagem de hora: novo contador na hora seguinte', async () => {
    const l = new MemoryLedger();
    const cfg2 = { ...A, hourlyCap: 2 };
    await touchAll(l, 6, cfg2);
    const h0: string[] = [];
    for (let i = 0; i < 6; i++) h0.push((await alloc(`fp${i}`, l, cfg2, NOW)).reason);
    expect(h0.filter((r) => r === 'alloc_hit')).toHaveLength(2);
    expect(h0.filter((r) => r === 'hourly_cap')).toHaveLength(4);
    const h1: string[] = [];
    for (let i = 0; i < 6; i++) h1.push((await alloc(`fp${i}`, l, cfg2, NOW + HOUR)).reason);
    expect(h1.filter((r) => r === 'alloc_hit')).toHaveLength(2);
  });

  it('o contador só é tocado por quem chegou a alloc_hit ou ao teto', async () => {
    const l = new MemoryLedger();
    const cfg2 = { ...A, globalPct: 50, hourlyCap: 1000 };
    const n = 300;
    await touchAll(l, n, cfg2); // primeiros hits: não contam
    expect(l.peek(spinKey('clone', NOW))).toBe(0);
    let eligible = 0;
    let hits = 0;
    for (let i = 0; i < n; i++) {
      if (serverBucket(`fp${i}`, cfg2.epoch) < 50) eligible++;
      if ((await alloc(`fp${i}`, l, cfg2)).reason === 'alloc_hit') hits++;
    }
    expect(hits).toBe(eligible);
    expect(l.peek(spinKey('clone', NOW))).toBe(eligible); // bucket_out não consome o teto
  });

  it('hourlyCap 0 nunca aloca', async () => {
    const l = new MemoryLedger();
    const cfg0 = { ...A, hourlyCap: 0 };
    await touchAll(l, 20, cfg0);
    for (let i = 0; i < 20; i++) {
      const r = await alloc(`fp${i}`, l, cfg0);
      expect(r.decision).toBe('COMPLETA');
      expect(r.reason).toBe('hourly_cap');
    }
  });

  it('50 chamadas concorrentes com ledger que cede, teto 10: exatamente 10 alloc_hit', async () => {
    const l = new YieldingLedger(new MemoryLedger(), 2);
    const cfg10 = { ...A, hourlyCap: 10 };
    const fps = Array.from({ length: 50 }, (_, i) => `fp${i}`);
    const firsts = await Promise.all(fps.map((fp) => alloc(fp, l, cfg10)));
    expect(firsts.every((r) => r.reason === 'first_hit')).toBe(true);
    const rets = await Promise.all(fps.map((fp) => alloc(fp, l, cfg10)));
    expect(rets.filter((r) => r.reason === 'alloc_hit')).toHaveLength(10);
    expect(rets.filter((r) => r.reason === 'hourly_cap')).toHaveLength(40);
  });

  it('o harness realmente entrelaça: um ledger incr não atômico estoura o teto', async () => {
    class NonAtomic implements Ledger {
      private readonly seen = new Set<string>();
      private n = 0;
      touch(fp: string): Promise<'new' | 'returning'> {
        const had = this.seen.has(fp);
        this.seen.add(fp);
        return Promise.resolve(had ? 'returning' : 'new');
      }
      async incr(): Promise<number> {
        const read = this.n; // lê
        await new Promise<void>((r) => setTimeout(r, 0)); // cede entre ler e escrever
        this.n = read + 1; // escreve
        return this.n;
      }
    }
    const l = new NonAtomic();
    const cfg10 = { ...A, hourlyCap: 10 };
    const fps = Array.from({ length: 50 }, (_, i) => `fp${i}`);
    await Promise.all(fps.map((fp) => alloc(fp, l, cfg10)));
    const rets = await Promise.all(fps.map((fp) => alloc(fp, l, cfg10)));
    expect(rets.filter((r) => r.reason === 'alloc_hit').length).toBeGreaterThan(10);
  });
});

describe('ordem e allowlist', () => {
  it('first_hit vence alloc_paused; pausa só vale no retorno', async () => {
    const l = new MemoryLedger();
    const paused = { ...A, paused: true };
    expect((await alloc('fpA', l, paused)).reason).toBe('first_hit');
    expect((await alloc('fpA', l, paused)).reason).toBe('alloc_paused');
  });

  it('hit allowlistado não consome teto e não escreve no ledger', async () => {
    const { l, calls, inner } = spy();
    const c = cfg({}, 100);
    for (let i = 0; i < 5; i++) {
      await decide(req({ requestId: `r${i}`, headers: { 'user-agent': 'facebookexternalhit/1.1' } }), c, l);
      await decide(req({ requestId: `a${i}`, asn: 32934 }), c, l);
    }
    expect(calls).toEqual({ touch: 0, incr: 0 });
    expect(inner.peek(spinKey('clone', NOW))).toBe(0);
  });

  it('ASN da Meta + UA GPTBot => política de IA vem antes da allowlist (página segura)', async () => {
    const { l, calls } = spy();
    const r = await decide(
      req({ asn: 32934, headers: { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' } }),
      cfg({ safePages: { 'clone.example': 'https://seguro.example/p' } }),
      l,
    );
    expect(r.policy.action).toBe('block');
    expect(r.reason).toBe('ai_policy');
    expect(r.decision).toBe('REDUZIDA');
    expect(r.rule).toBe('ai_policy_safe');
    expect(calls).toEqual({ touch: 0, incr: 0 });
  });

  it('ASN da Meta + facebookexternalhit => allowlist, sem block', async () => {
    const r = await decide(
      req({ asn: 32934, headers: { 'user-agent': 'facebookexternalhit/1.1' } }),
      cfg(),
      new MemoryLedger(),
    );
    expect(r.reason).toBe('allowlist');
    expect(r.rule).toBe('platform_ua');
    expect(r.policy.action).toBe('allow');
  });

  it('GPTBot em AS15169 (Google) e em IP próprio/de cliente: bloqueado, allowlist não isenta', async () => {
    const gpt = { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' };
    const c = cfg({ ownIps: ['198.51.100.0/24'], clientAsns: [64999] });
    for (const over of [{ asn: 15169 }, { ip: '198.51.100.7' }, { asn: 64999 }]) {
      const r = await decide(req({ ...over, headers: gpt }), c, new MemoryLedger());
      expect(r.policy.action).toBe('block');
    }
  });

  it('com aiPolicy allow, a allowlist volta a valer para o GPTBot', async () => {
    const r = await decide(
      req({ asn: 15169, headers: { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' } }),
      cfg({ aiPolicy: 'allow' }),
      new MemoryLedger(),
    );
    expect(r.rule).toBe('platform_asn');
  });

  it('GPTBot fora da Meta continua bloqueado', async () => {
    const r = await decide(
      req({ headers: { ...BROWSER_HEADERS, 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' } }),
      cfg(),
      new MemoryLedger(),
    );
    expect(r.policy.action).toBe('block');
  });
});

describe('3. sobreposição IA x PLATFORM_UA', () => {
  /** Um UA realista por padrão de PLATFORM_UA. Padrão novo sem amostra aqui derruba o teste. */
  const PLATFORM_SAMPLES: Record<string, string> = {
    facebookexternalhit: 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    facebot: 'Facebot',
    'adsbot-google': 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36 (compatible; AdsBot-Google-Mobile; +http://www.google.com/mobile/adsbot.html)',
    'mediapartners-google': 'Mediapartners-Google',
    googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'google-inspectiontool': 'Mozilla/5.0 (compatible; Google-InspectionTool/1.0)',
    bingbot: 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
    adidxbot: 'Mozilla/5.0 (compatible; adidxbot/2.0; +http://www.bing.com/bingbot.htm)',
    bytespider: 'Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; Bytespider; spider-feedback@bytedance.com)',
    tiktokspider: 'Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; TikTokSpider; ttspider-feedback@tiktok.com)',
  };
  /** UA de plataforma que, por decisão documentada, é BLOQUEADO em vez de allowlistado. Vazio. */
  const DOCUMENTED_BLOCKS: Record<string, string> = {};
  /** Nunca podem ser bloqueados, em nenhuma combinação. */
  const ALWAYS_ALLOW = ['adsbot-google', 'tiktokspider', 'bytespider'];

  const AI_SAMPLES: Record<string, string> = {
    GPTBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)',
    'ChatGPT-User': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
    'OAI-SearchBot': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot',
    'ChatGPT Agent': 'Mozilla/5.0 (compatible; ChatGPT Agent/1.0; +https://openai.com)',
    'OpenAI Operator': 'Mozilla/5.0 (compatible; OpenAI Operator/1.0)',
    ClaudeBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
    'Claude-User': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +claude-user@anthropic.com)',
    'Claude-SearchBot': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +claude-searchbot@anthropic.com)',
    'Claude-Web': 'Mozilla/5.0 (compatible; Claude-Web/1.0; +https://www.anthropic.com)',
    'Claude-Code': 'claude-code/1.0',
    'PerplexityBot': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
    'Perplexity-User': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)',
    Gemini: 'Google-Gemini-CLI/0.1',
    CCBot: 'CCBot/2.0 (https://commoncrawl.org/faq/)',
    Amazonbot: 'Mozilla/5.0 AppleWebKit/600.2.5 (KHTML, like Gecko) Version/8.0.2 Safari/600.2.5 (Amazonbot/0.1; +https://developer.amazon.com/support/amazonbot)',
    'Meta-ExternalAgent': 'meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
    'Applebot-Extended': 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (Applebot-Extended/0.1)',
    Cohere: 'Mozilla/5.0 (compatible; cohere-ai/1.0)',
    Diffbot: 'Mozilla/5.0 (compatible; Diffbot/0.1; +http://www.diffbot.com)',
    DeepSeekBot: 'Mozilla/5.0 (compatible; DeepSeekBot/1.0)',
    DoubaoBot: 'Mozilla/5.0 (compatible; DoubaoBot/1.0)',
    ERNIEBot: 'Mozilla/5.0 (compatible; ERNIEBot/1.0)',
    HunyuanBot: 'Mozilla/5.0 (compatible; HunyuanBot/1.0)',
    QwenBot: 'Mozilla/5.0 (compatible; QwenBot/1.0)',
    KimiBot: 'Mozilla/5.0 (compatible; KimiBot/1.0)',
    MistralAI: 'Mozilla/5.0 (compatible; MistralAI-User/1.0)',
    GrokBot: 'Mozilla/5.0 (compatible; Grok Bot/1.0)',
    YouBot: 'Mozilla/5.0 (compatible; YouBot/1.0)',
    AI2Bot: 'Mozilla/5.0 (compatible; AI2Bot/1.0)',
    Omgilibot: 'Mozilla/5.0 (compatible; Omgilibot/1.0)',
    ImagesiftBot: 'Mozilla/5.0 (compatible; ImagesiftBot/1.0)',
    Timpibot: 'Mozilla/5.0 (compatible; Timpibot/1.0)',
    'Kangaroo Bot': 'Mozilla/5.0 (compatible; Kangaroo Bot/1.0)',
    'Webzio-Extended': 'Mozilla/5.0 (compatible; Webzio-Extended/1.0)',
    PanguBot: 'Mozilla/5.0 (compatible; PanguBot/1.0)',
    FirecrawlAgent: 'Mozilla/5.0 (compatible; FirecrawlAgent/1.0)',
    TavilyBot: 'Mozilla/5.0 (compatible; TavilyBot/1.0)',
    ExaBot: 'Mozilla/5.0 (compatible; ExaBot/1.0)',
    LinkupBot: 'Mozilla/5.0 (compatible; LinkupBot/1.0)',
    QueritBot: 'Mozilla/5.0 (compatible; QueritBot/1.0)',
    MiniMaxAgent: 'Mozilla/5.0 (compatible; MiniMaxAgent/1.0)',
    'Manus-User': 'Mozilla/5.0 (compatible; Manus-User/1.0)',
    Cursor: 'Mozilla/5.0 (compatible; Cursor/0.50)',
    DuckAssistBot: 'Mozilla/5.0 (compatible; DuckAssistBot/1.0)',
    Scrapy: 'Scrapy/2.11 (+https://scrapy.org)',
  };

  const allowOutcome = async (ua: string, over: Record<string, unknown> = {}) =>
    decide(req({ headers: { 'user-agent': ua }, ...over }), cfg({ aiPolicy: 'block' }), new MemoryLedger());

  it('toda entrada de PLATFORM_UA tem uma amostra, e toda amostra casa o seu padrão', () => {
    expect(PLATFORM_UA.map((r) => r.source).sort()).toEqual(Object.keys(PLATFORM_SAMPLES).sort());
    for (const re of PLATFORM_UA) expect(re.test(PLATFORM_SAMPLES[re.source]!)).toBe(true);
  });

  it('cada UA de plataforma => allowlist (ou block documentado), em host próprio e em clone', async () => {
    for (const [src, ua] of Object.entries(PLATFORM_SAMPLES)) {
      for (const host of ['meusite.com.br', 'clone.example']) {
        const r = await allowOutcome(ua, { host });
        if (DOCUMENTED_BLOCKS[src]) {
          expect(r.policy.action, src).toBe('block');
        } else {
          expect(r.reason, src).toBe('allowlist');
          expect(r.policy.action, src).toBe('allow');
        }
      }
    }
  });

  it('AdsBot-Google e TikTokSpider são SEMPRE allowlist, mesmo colados a qualquer token de IA', async () => {
    const aiTokens = ['GPTBot/1.1', 'ClaudeBot/1.0', 'CCBot/2.0', 'Bytespider', 'meta-externalagent/1.1', 'PerplexityBot'];
    for (const src of ALWAYS_ALLOW) {
      expect(DOCUMENTED_BLOCKS[src]).toBeUndefined();
      for (const tok of aiTokens) {
        const r = await allowOutcome(`${PLATFORM_SAMPLES[src]} ${tok}`);
        expect(r.reason, `${src}+${tok}`).toBe('allowlist');
      }
    }
  });

  it('cada crawler de IA da lista tem amostra e é bloqueado; nenhum casa PLATFORM_UA', async () => {
    expect(AI_CRAWLERS.map(([n]) => n).sort()).toEqual(Object.keys(AI_SAMPLES).sort());
    for (const [name, ua] of Object.entries(AI_SAMPLES)) {
      expect(isCrawlerUa(ua), name).toBe(false);
      expect(detectAiCrawler(normalize({ 'user-agent': ua }).uaNorm), name).toBe(name);
      const r = await allowOutcome(ua);
      expect(r.policy.action, name).toBe('block');
    }
  });

  it('Bytespider é PLATFORM_UA: nunca 403 (IA) nem 429 (rate limit), mesmo com score alto', async () => {
    const ua = PLATFORM_SAMPLES['bytespider']!;
    expect(detectAiCrawler(normalize({ 'user-agent': ua }).uaNorm)).toBeNull();
    const r = await decide(
      req({ asn: 16509, headers: { 'user-agent': ua, accept: '', 'accept-language': '', 'accept-encoding': '' } }),
      cfg({ aiPolicy: 'block' }),
      new MemoryLedger(),
    );
    expect(r.reason).toBe('allowlist');
    expect(r.policy.action).toBe('allow');
  });

  it('aiBlock devolve null para UA de plataforma mesmo com aiPolicy block', () => {
    const c = normalize({ 'user-agent': `${PLATFORM_SAMPLES['adsbot-google']} GPTBot/1.1` });
    expect(aiBlock(c, cfg({ aiPolicy: 'block' }))).toBeNull();
  });
});

describe('record: rcid', () => {
  it('ENCAMINHAR: rcid = makeRcid(ts, requestId), igual ao último parâmetro da location; 1º hit sem rcid', async () => {
    const l = new MemoryLedger();
    const first = await decide(req({ path: '/lp?utm_source=fb' }), cfg(), l);
    expect(first.rcid).toBeNull();
    const r = await decide(req({ requestId: 'abc', path: '/lp?utm_source=fb' }), cfg(), l);
    expect(r.rcid).toBe(makeRcid(r.ts, 'abc'));
    expect(r.rcid).toMatch(RCID_RE);
    expect(new URL(r.location!).searchParams.get('rcid')).toBe(r.rcid);
    expect(r.location!.endsWith(`rcid=${r.rcid}`)).toBe(true);
  });

  it('replay detecta rcid adulterado', async () => {
    const l = new MemoryLedger();
    await decide(req(), cfg(), l);
    const input = req({ requestId: 'r2' });
    const record = await decide(input, cfg(), l);
    expect((await replay({ input, record: { ...record, rcid: 'rc_forjado' } }, cfg())).ok).toBe(false);
  });
});
