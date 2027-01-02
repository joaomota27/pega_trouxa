import { defaultConfig, FailingLedger, MemoryLedger, replay, type DesvioConfig } from '@desvio/core';
import { describe, expect, it } from 'vitest';
import { createHandler, type Deps } from '../src/handler';
import type { Ctx, Ledger, LogRow } from '../src/ports';

const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const BROWSER: Record<string, string> = {
  'user-agent': CHROME,
  accept: 'text/html',
  'accept-language': 'pt-BR,pt;q=0.9',
  'accept-encoding': 'gzip, br',
  'sec-fetch-mode': 'navigate',
  'sec-ch-ua': '"Chromium";v="124", "Google Chrome";v="124"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'cf-connecting-ip': '203.0.113.10',
};

const CFG: DesvioConfig = defaultConfig({
  version: 'v1',
  ownHosts: ['meusite.com.br', 'rec.example'],
  recoveryUrl: 'https://rec.example/lp',
  rateLimitPerMin: 2,
  snippetMinVersion: 2,
  snippetCurrentVersion: 3,
  allocation: { paused: false, globalPct: 100, epoch: 1, hourlyCap: 1000, ttlSec: 86400 },
});

function setup(opts: { cfg?: DesvioConfig | null; ledger?: Ledger; upstream?: (req: Request) => Response } = {}) {
  const rows: LogRow[] = [];
  const pending: Promise<unknown>[] = [];
  let n = 0;
  const upstreamCalls: string[] = [];
  const deps: Deps = {
    config: { get: () => Promise.resolve(opts.cfg === undefined ? CFG : opts.cfg) },
    ledger: opts.ledger ?? new MemoryLedger(),
    sink: { write: (r) => (rows.push(r), Promise.resolve()) },
    upstream: (req) => {
      upstreamCalls.push(req.url);
      return Promise.resolve(opts.upstream ? opts.upstream(req) : new Response('PAGE', { status: 200 }));
    },
    clone: {
      campaigns: { get: () => Promise.resolve(null) },
      ledger: opts.ledger ?? new MemoryLedger(),
      clicks: { write: (r) => (rows.push(r as never), Promise.resolve()) },
      fallbackUrl: 'https://fallback.example/',
      now: () => Date.UTC(2026, 11, 6, 12, 0, 0),
      newId: () => 'cid',
    },
    now: () => Date.UTC(2026, 11, 6, 12, 0, n++),
    newId: () => `id${n}`,
  };
  const handle = createHandler(deps);
  const ctx: Ctx = { waitUntil: (p) => void pending.push(p) };
  const call = async (url: string, headers: Record<string, string> = {}, init: RequestInit = {}) => {
    const res = await handle(new Request(url, { headers: { ...BROWSER, ...headers }, ...init }), ctx);
    await Promise.all(pending);
    return res;
  };
  return { call, rows, upstreamCalls, deps };
}

describe('edge: fluxo de conteúdo', () => {
  it('domínio próprio: serve a origem, sem redirect', async () => {
    const { call, rows } = setup();
    for (let i = 0; i < 3; i++) {
      const r = await call('https://meusite.com.br/?utm_source=fb');
      expect(r.status).toBe(200);
      expect(await r.text()).toBe('PAGE');
    }
    expect(rows.every((x) => x.kind === 'decision' && x.action === 'served')).toBe(true);
  });

  it('clone via edge a 100%: 1º hit serve, 2º recebe 302 com atribuição e rcid', async () => {
    const { call } = setup();
    const first = await call('https://clone.example/?utm_source=fb&fbclid=F1&x=1');
    expect(first.status).toBe(200);

    const second = await call('https://clone.example/?utm_source=fb&utm_campaign=c1&fbclid=F1&x=1');
    expect(second.status).toBe(302);
    const loc = new URL(second.headers.get('location') ?? '');
    expect(loc.origin + loc.pathname).toBe('https://rec.example/lp');
    expect(loc.searchParams.get('utm_source')).toBe('fb');
    expect(loc.searchParams.get('utm_campaign')).toBe('c1');
    expect(loc.searchParams.get('fbclid')).toBe('F1');
    expect(loc.searchParams.get('rcid')).toMatch(/^rc_/);
    expect(loc.searchParams.has('x')).toBe(false);
  });

  it('302 não carrega header próprio identificando o serviço', async () => {
    const { call } = setup();
    await call('https://clone.example/');
    const r = await call('https://clone.example/');
    const names: string[] = [];
    r.headers.forEach((_v, k) => names.push(k));
    expect(names.sort()).toEqual(['cache-control', 'location']);
  });

  it('plataformas de anúncio: sempre completa, mesmo em retorno a 100%', async () => {
    const { call } = setup();
    for (const ua of ['facebookexternalhit/1.1', 'Mozilla/5.0 (compatible; Googlebot/2.1)']) {
      for (let i = 0; i < 3; i++) {
        const r = await call('https://clone.example/', { 'user-agent': ua });
        expect(r.status).toBe(200);
      }
    }
  });

  it('crawler de IA nunca recebe 403: sem página segura, a completa (safe_unavailable); sem tocar o ledger', async () => {
    const { call, rows } = setup();
    const r = await call('https://meusite.com.br/', { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' });
    expect(r.status).toBe(200);
    expect(rows[0]).toMatchObject({ kind: 'decision', action: 'served', record: { decision: 'COMPLETA', reason: 'safe_unavailable' } });
  });

  it('score médio (70 a 84) no clone: rate limit por fingerprint, nunca 403 (de 85 para cima vai à página segura)', async () => {
    const { call } = setup({ cfg: { ...CFG, weights: { hints_inconsistent: 0 } } });
    const h = { 'user-agent': 'python-requests/2.31.0' };
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await call('https://clone.example/', h)).status);
    // 1º hit serve; o retorno é encaminhado (alocação a 100%); depois o limite por fingerprint vence
    expect(codes).toEqual([200, 302, 429, 429]);
  });

  it('score médio no PRÓPRIO site: nunca 429 (rateLimitApplied false), o veredito fica registrado', async () => {
    const { call, rows } = setup({ cfg: { ...CFG, weights: { hints_inconsistent: 0 } } });
    const h = { 'user-agent': 'python-requests/2.31.0' };
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await call('https://meusite.com.br/', h)).status);
    expect(codes).toEqual([200, 200, 200, 200, 200, 200]);
    const dec = rows.filter((x) => x.kind === 'decision');
    expect(dec.at(-1)).toMatchObject({ record: { reason: 'own_host', rateLimitApplied: false, policy: { action: 'rate_limit' } } });
  });

  it('UA de plataforma forjado dispensa o rate limit (e só ele)', async () => {
    const { call } = setup();
    for (let i = 0; i < 5; i++) {
      const r = await call('https://meusite.com.br/', { 'user-agent': 'facebookexternalhit/1.1' });
      expect(r.status).toBe(200);
    }
  });

  it('Bytespider nunca leva 429 nem 403 (pode ser o revisor do TikTok)', async () => {
    const { call } = setup();
    for (let i = 0; i < 6; i++) {
      const r = await call('https://meusite.com.br/', {
        'user-agent': 'Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)',
      });
      expect(r.status).toBe(200);
    }
  });

  it('GPTBot vindo de ASN do Google: a política de IA vem antes da allowlist (sem página segura, 200 completa)', async () => {
    const { deps } = setup();
    const handle = createHandler(deps);
    const req = new Request('https://meusite.com.br/', { headers: { ...BROWSER, 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' } });
    Object.defineProperty(req, 'cf', { value: { asn: 15169 } });
    expect((await handle(req, { waitUntil: () => undefined })).status).toBe(200);
  });

  it('sem config válida: só repassa, não loga, não redireciona', async () => {
    const { call, rows, upstreamCalls } = setup({ cfg: null });
    await call('https://clone.example/');
    const r = await call('https://clone.example/');
    expect(r.status).toBe(200);
    expect(upstreamCalls).toHaveLength(2);
    expect(rows).toHaveLength(0);
  });

  it('ledger fora do ar: abre para COMPLETA e registra ledger_error', async () => {
    const { call, rows } = setup({ ledger: new FailingLedger('LEDGER_TIMEOUT') });
    for (let i = 0; i < 3; i++) expect((await call('https://clone.example/')).status).toBe(200);
    const last = rows[2];
    expect(last?.kind === 'decision' && last.record.reason).toBe('ledger_error');
    expect(last?.kind === 'decision' && last.record.obs.error).toBe('LEDGER_TIMEOUT');
  });

  it('bug (erro que não é LedgerError): serve a origem e reporta em onError', async () => {
    const bug: Ledger = {
      touch: () => Promise.reject(new TypeError('bug')),
      incr: () => Promise.resolve(1),
    };
    const errors: unknown[] = [];
    const { call, deps } = setup({ ledger: bug });
    deps.onError = (e) => errors.push(e);
    const r = await call('https://clone.example/');
    expect(r.status).toBe(200);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(TypeError);
  });

  it('o 302 usa a location gravada no record', async () => {
    const { call, rows } = setup();
    await call('https://clone.example/?utm_source=fb&gclid=G');
    const r = await call('https://clone.example/?utm_source=fb&gclid=G');
    const row = rows[1];
    expect(row?.kind === 'decision' && row.record.location).toBe(r.headers.get('location'));
  });

  it('o log de decisão reproduz a decisão no replay', async () => {
    const { call, rows } = setup();
    await call('https://clone.example/?utm_source=fb');
    await call('https://clone.example/?utm_source=fb');
    for (const row of rows) {
      if (row.kind !== 'decision') throw new Error('esperado decision');
      expect(Object.keys(row.input.headers)).not.toContain('cookie');
      const res = await replay({ input: row.input, record: row.record }, CFG);
      expect(res.diff).toEqual([]);
    }
  });
});

describe('edge: HTML proxied', () => {
  const html = () =>
    new Response('<html></html>', {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=600', etag: '"x"' },
    });

  it('recebe no-store e perde validadores de cache', async () => {
    const { call } = setup({ upstream: html });
    const r = await call('https://meusite.com.br/');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('etag')).toBeNull();
    expect(await r.text()).toBe('<html></html>');
  });

  it('o 1º hit de clone (COMPLETA) também é no-store', async () => {
    const { call } = setup({ upstream: html });
    const r = await call('https://clone.example/');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('recurso que não é HTML mantém o cache da origem', async () => {
    const { call } = setup({
      upstream: () => new Response('png', { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=600' } }),
    });
    const r = await call('https://meusite.com.br/a.png');
    expect(r.headers.get('cache-control')).toBe('public, max-age=600');
  });
});

describe('edge: POST /o', () => {
  const body = (o: Record<string, unknown> = {}) =>
    JSON.stringify({ v: 3, host: 'clone.io', b: 31, d: 1, tz: 'America/Sao_Paulo', sw: 390, atr: '?utm_source=fb', ...o });
  const post = (call: ReturnType<typeof setup>['call'], b: string, headers: Record<string, string> = {}) =>
    call('https://edge.example/o', { 'content-type': 'text/plain', ...headers }, { method: 'POST', body: b });

  it('beacon válido: 204 e linha de log com bucket e consistência', async () => {
    const { call, rows, upstreamCalls } = setup();
    const r = await post(call, body());
    expect(r.status).toBe(204);
    expect(await r.text()).toBe('');
    expect(upstreamCalls).toHaveLength(0);
    expect(rows[0]).toMatchObject({
      kind: 'beacon',
      ok: true,
      consistent: true,
      beacon: { b: 31, d: 1, host: 'clone.io' },
      configVersion: 'v1',
    });
  });

  it('beacon v2 (antigo) é aceito, marcado stale e sem rc', async () => {
    const { call, rows } = setup();
    expect((await post(call, body({ v: 2, rc: 'rc_forjado1' }))).status).toBe(204);
    expect(rows[0]).toMatchObject({ kind: 'beacon', ok: true, beacon: { v: 2, stale: true, host: 'clone.io' } });
    expect(rows[0]?.kind === 'beacon' && rows[0].beacon?.rc).toBeUndefined();
  });

  it('rc e atr filtrado vão para o log do beacon', async () => {
    const { call, rows } = setup();
    await post(call, body({ v: 3, rc: 'rc_lx3k9z1a2b', atr: 'utm_source=fb&rcid=rc_lx3k9z1a2b' }));
    expect(rows[0]).toMatchObject({ kind: 'beacon', ok: true, beacon: { rc: 'rc_lx3k9z1a2b' } });
    await post(call, body({ rc: 'RC_forjado' }));
    expect(rows[1]).toMatchObject({ ok: false, reason: 'bad_rc' });
  });

  it('d incoerente com o PCT (allocation.globalPct) é marcado, não rejeitado', async () => {
    const { call, rows } = setup();
    await post(call, body({ b: 80, d: 0 })); // globalPct 100: b=80 estaria abaixo do PCT, então d=0 não bate
    expect(rows[0]).toMatchObject({ ok: true, consistent: false });
  });

  it('snippet revogado, host próprio e lixo: 204 e log de rejeição', async () => {
    const { call, rows } = setup();
    expect((await post(call, body({ v: 1 }))).status).toBe(204);
    expect((await post(call, body({ host: 'www.meusite.com.br' }))).status).toBe(204);
    expect((await post(call, 'lixo')).status).toBe(204);
    expect(rows.map((r) => (r.kind === 'beacon' ? r.reason : null))).toEqual(['revoked', 'own_host', 'bad_json']);
  });

  it('corpo grande e beacon de plataforma: 204 sem log', async () => {
    const { call, rows } = setup();
    expect((await post(call, body(), { 'content-length': '999999' })).status).toBe(204);
    expect((await post(call, body(), { 'user-agent': 'facebookexternalhit/1.1' })).status).toBe(204);
    expect(rows).toHaveLength(0);
  });

  it('GET /o não é beacon: segue o pipeline normal', async () => {
    const { call, rows } = setup();
    const r = await call('https://meusite.com.br/o');
    expect(r.status).toBe(200);
    expect(rows[0]?.kind).toBe('decision');
  });
});

describe('edge: regras do snapshot', () => {
  const RULE = { id: 'r1', name: 'tudo', action: 'ENCAMINHAR' as const, condition: { field: 'host' as const, op: 'contains' as const, value: '.' } };
  const withRule = (action: 'ENCAMINHAR' | 'COMPLETA' = 'ENCAMINHAR') =>
    defaultConfig({ ...CFG, allocation: { ...CFG.allocation, globalPct: 0 }, rules: [{ ...RULE, action }] });

  it('regra ENCAMINHAR: 1º hit serve (200), retorno recebe 302 mesmo com alocação em 0%', async () => {
    const { call, rows } = setup({ cfg: withRule() });
    expect((await call('https://clone.example/?utm_source=fb')).status).toBe(200);
    const r = await call('https://clone.example/?utm_source=fb');
    expect(r.status).toBe(302);
    const dec = rows.filter((x) => x.kind === 'decision');
    expect(dec).toHaveLength(2);
    expect(dec[1]).toMatchObject({ action: 'redirected', status: 302, record: { reason: 'rule', obs: { ruleId: 'r1' } } });
  });

  it('chegada no host de recuperação com rcid e regra ENCAMINHAR que casa em tudo: 200, UMA linha, location nula, rcid adotado', async () => {
    const { call, rows } = setup({ cfg: withRule() });
    const r = await call('https://rec.example/lp?rcid=rc_lx3k9z1a2b');
    expect(r.status).toBe(200);
    const dec = rows.filter((x) => x.kind === 'decision');
    expect(dec).toHaveLength(1);
    expect(dec[0]).toMatchObject({ action: 'served', record: { reason: 'rule', rule: 'rule:r1:own', location: null, rcid: 'rc_lx3k9z1a2b' } });
  });

  it('regra COMPLETA isenta do rate limit: bot com 6 retornos nunca leva 429', async () => {
    const { call } = setup({ cfg: withRule('COMPLETA') });
    for (let i = 0; i < 6; i++) {
      const r = await call('https://clone.example/', { 'user-agent': 'python-requests/2.31', accept: '*/*' });
      expect(r.status).toBe(200);
    }
  });

  it('o log mantém o veredito rate_limit e marca rateLimitApplied false (nada reescrito para allow)', async () => {
    const { call, rows } = setup({ cfg: { ...withRule('COMPLETA'), weights: { hints_inconsistent: 0 } } });
    for (let i = 0; i < 3; i++) await call('https://clone.example/', { 'user-agent': 'python-requests/2.31', accept: '*/*' });
    const ruled = rows.filter((x) => x.kind === 'decision' && x.record.reason === 'rule');
    expect(ruled.length).toBeGreaterThan(0);
    for (const x of ruled) expect(x).toMatchObject({ action: 'served', record: { policy: { action: 'rate_limit' }, rateLimitApplied: false } });
  });

  it('SEM regra o mesmo bot leva 429 (controle do teste acima)', async () => {
    const { call } = setup({ cfg: { ...CFG, weights: { hints_inconsistent: 0 } } });
    const st: number[] = [];
    for (let i = 0; i < 5; i++) st.push((await call('https://clone.example/', { 'user-agent': 'python-requests/2.31', accept: '*/*' })).status);
    expect(st).toContain(429);
  });
});

describe('edge: REDUZIDA = página segura (302 para safe_url)', () => {
  const PAGE = 'https://seguro.example/oferta';
  const BOTUA = { 'user-agent': 'python-requests/2.31', accept: '*/*' };
  const cfgSafe = (withPage = true): DesvioConfig => ({
    ...CFG,
    safeHosts: withPage ? ['seguro.example'] : [],
    safePages: withPage ? { 'meusite.com.br': PAGE, 'clone.example': PAGE } : {},
    allocation: { ...CFG.allocation, globalPct: 0 },
    rules: [{ id: 'red', name: 'segura', action: 'REDUZIDA' as const, condition: { field: 'path' as const, op: 'contains' as const, value: '/oferta' } }],
  });
  const html = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
  const decisions = (rows: LogRow[]) => rows.filter((x) => x.kind === 'decision');

  it('regra REDUZIDA no retorno (clone): 302 para a safe_url, sem rcid, sem chamar a origem, ação reduced', async () => {
    const { call, rows, upstreamCalls } = setup({ cfg: cfgSafe(), upstream: () => html('COMPLETA') });
    const first = await call('https://clone.example/oferta?utm_source=fb');
    expect(first.status).toBe(200); // 1º hit de humano: venda
    const n = upstreamCalls.length;
    const second = await call('https://clone.example/oferta?utm_source=fb');
    expect(second.status).toBe(302);
    expect(second.headers.get('location')).toBe(PAGE);
    expect(second.headers.get('cache-control')).toBe('no-store');
    expect(upstreamCalls.length).toBe(n); // o edge não busca nem re-serve a página segura
    expect(decisions(rows).at(-1)).toMatchObject({ action: 'reduced', status: 302, record: { decision: 'REDUZIDA', reason: 'rule', location: PAGE, rcid: null } });
  });

  it('domínio próprio: a regra vale já no 1º hit (302 para a página segura)', async () => {
    const { call } = setup({ cfg: cfgSafe() });
    const r = await call('https://meusite.com.br/oferta');
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe(PAGE);
  });

  it('sem página segura para o domínio: página completa 200 e COMPLETA safe_unavailable, nunca 404 nem 403', async () => {
    const { call, rows } = setup({ cfg: cfgSafe(false), upstream: () => html('COMPLETA') });
    const r = await call('https://meusite.com.br/oferta');
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('COMPLETA');
    expect(decisions(rows).at(-1)).toMatchObject({ action: 'served', record: { decision: 'COMPLETA', reason: 'safe_unavailable' } });
  });

  it('ferramenta (score alto) vai para a página segura já no 1º hit e nunca leva 429', async () => {
    const { call } = setup({ cfg: cfgSafe() });
    for (let i = 0; i < 6; i++) {
      const r = await call('https://clone.example/', BOTUA);
      expect(r.status).toBe(302);
      expect(r.headers.get('location')).toBe(PAGE);
    }
  });

  it('crawler de IA: 302 para a página segura (nunca 403); sem página, 200', async () => {
    const ia = { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' };
    const a = await setup({ cfg: cfgSafe() }).call('https://clone.example/', ia);
    expect(a.status).toBe(302);
    const b = await setup({ cfg: cfgSafe(false) }).call('https://clone.example/', ia);
    expect(b.status).toBe(200);
  });

  it('plataforma de anúncio NUNCA é mandada para a página segura: 200 sempre, com regra que casa e com score alto', async () => {
    const { call } = setup({ cfg: cfgSafe() });
    for (const ua of ['facebookexternalhit/1.1', 'Mozilla/5.0 (compatible; Googlebot/2.1)', 'Mozilla/5.0 (compatible; AdsBot-Google)', 'Bytespider', 'Mozilla/5.0 (compatible; bingbot/2.0)']) {
      for (let i = 0; i < 3; i++) {
        const r = await call('https://clone.example/oferta', { 'user-agent': ua });
        expect(r.status, ua).toBe(200);
      }
    }
  });

  it('__v=2 em host próprio manda para a página segura; __v=1 a completa; __v nunca chega na origem', async () => {
    const { call, upstreamCalls, rows } = setup({ cfg: cfgSafe(), upstream: () => html('COMPLETA') });
    const two = await call('https://meusite.com.br/oferta?__v=2');
    expect(two.status).toBe(302);
    expect(two.headers.get('location')).toBe(PAGE);
    expect(await (await call('https://meusite.com.br/oferta?__v=1')).text()).toBe('COMPLETA');
    expect(upstreamCalls.length).toBeGreaterThan(0);
    expect(upstreamCalls.every((u) => !u.includes('__v'))).toBe(true);
    expect(decisions(rows).map((x) => (x as { record: { reason: string } }).record.reason)).toEqual(['preview', 'preview']);
  });

  it('dvr e __v somem da requisição à origem em todo caminho de página completa', async () => {
    const { call, upstreamCalls } = setup({ cfg: cfgSafe(false), upstream: () => html('COMPLETA') });
    await call('https://meusite.com.br/outra?dvr=1&__v=1&a=1');
    expect(upstreamCalls.every((u) => !/dvr|__v/.test(u))).toBe(true);
  });
});

describe('edge: host de página segura (kind safe)', () => {
  const cfgS = (): DesvioConfig => ({
    ...CFG,
    safeHosts: ['seguro.example'],
    allocation: { ...CFG.allocation, globalPct: 100 },
    rules: [{ id: 'tudo', name: 'tudo', action: 'REDIRECIONAR' as const, target: 'https://b.example/x', condition: { field: 'host' as const, op: 'contains' as const, value: '.' } }],
  });
  it('chegada em host safe serve a página do host e não decide nada: sem regra, sem 302, sem linha de decisão', async () => {
    const { call, rows } = setup({ cfg: cfgS(), upstream: () => new Response('SEGURA', { headers: { 'content-type': 'text/html' } }) });
    for (let i = 0; i < 3; i++) {
      const r = await call('https://seguro.example/?fbclid=1&utm_source=fb', { 'user-agent': 'python-requests/2.31' });
      expect(r.status).toBe(200);
      expect(await r.text()).toBe('SEGURA');
    }
    const w = await call('https://x.seguro.example/oferta');
    expect(w.status).toBe(200);
    expect(rows.filter((x) => x.kind === 'decision')).toHaveLength(0);
  });
  it('a mesma regra segue valendo num host próprio (controle)', async () => {
    const { call } = setup({ cfg: cfgS() });
    expect((await call('https://meusite.com.br/')).status).toBe(302);
  });
  it('beacon cujo host é safe é rejeitado (safe_host), como o próprio', async () => {
    const { call, rows } = setup({ cfg: cfgS() });
    const b = JSON.stringify({ v: 3, host: 'seguro.example', b: 31, d: 1, tz: 'America/Sao_Paulo', sw: 390, atr: '' });
    await call('https://edge.example/o', { 'content-type': 'text/plain' }, { method: 'POST', body: b });
    expect(rows.at(-1)).toMatchObject({ kind: 'beacon', ok: false, reason: 'safe_host' });
  });
  it('não vaza dvr nem __v para a origem do host safe', async () => {
    const seen: string[] = [];
    const { call } = setup({ cfg: cfgS(), upstream: (r) => (seen.push(r.url), new Response('x', { headers: { 'content-type': 'text/html' } })) });
    await call('https://seguro.example/?dvr=1&__v=2&a=1');
    expect(seen[0]).toBe('https://seguro.example/?a=1');
  });
});

describe('regra REDIRECIONAR', () => {
  const cfgRedir = (): DesvioConfig => ({
    ...CFG,
    rules: [{ id: 'meta', name: 'meta', action: 'REDIRECIONAR', target: 'https://oferta.example/p', condition: { field: 'origin', op: 'eq', value: 'meta' } }],
  });
  it('no próprio site, 1ª visita: 302 para o destino da regra, com utm e a marca anti-laço, sem rcid na URL', async () => {
    const { call, rows } = setup({ cfg: cfgRedir() });
    const r = await call('https://meusite.com.br/?fbclid=abc&utm_source=fb&x=1');
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe('https://oferta.example/p');
    expect(loc.searchParams.get('fbclid')).toBe('abc');
    expect(loc.searchParams.get('utm_source')).toBe('fb');
    expect(loc.searchParams.get('dvr')).toBe('1');
    expect(loc.searchParams.has('rcid')).toBe(false);
    expect(loc.searchParams.has('x')).toBe(false);
    expect(rows.filter((x) => x.kind === 'decision').at(-1)).toMatchObject({ action: 'redirected', record: { decision: 'ENCAMINHAR', origin: 'own', reason: 'rule' } });
  });
  it('quem não casa a regra (sem Meta) segue normal; quem já fez 2 saltos (dvr=2) não é redirecionado de novo', async () => {
    const { call } = setup({ cfg: cfgRedir() });
    expect((await call('https://meusite.com.br/')).status).toBe(200);
    expect((await call('https://meusite.com.br/?fbclid=abc&dvr=2')).status).toBe(200);
  });
  it('dvr nunca chega na origem (página completa e fallback)', async () => {
    const { call, upstreamCalls } = setup({ cfg: cfgRedir() });
    await call('https://meusite.com.br/?x=1&dvr=2');
    await call('https://meusite.com.br/?dvr=1');
    expect(upstreamCalls.length).toBeGreaterThan(0);
    expect(upstreamCalls.every((u) => !u.includes('dvr'))).toBe(true);
  });
  it('crawler da Meta nunca é redirecionado, mesmo com fbclid', async () => {
    const { call } = setup({ cfg: cfgRedir() });
    const r = await call('https://meusite.com.br/?fbclid=abc', { 'user-agent': 'facebookexternalhit/1.1' });
    expect(r.status).toBe(200);
  });
  it('não consome teto por hora nem para na pausa da alocação', async () => {
    const c = cfgRedir();
    c.allocation = { ...c.allocation, paused: true, hourlyCap: 0 };
    const { call } = setup({ cfg: c });
    for (let i = 0; i < 3; i++) expect((await call('https://meusite.com.br/?fbclid=abc')).status).toBe(302);
  });
});

describe('escudo anti-IA (robots.txt e cabeçalhos no domínio próprio)', () => {
  const html = () => new Response('<html>ok</html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  const robots = () => new Response('User-agent: *\nAllow: /\n', { status: 200, headers: { 'content-type': 'text/plain' } });

  it('página HTML do seu domínio ganha X-Robots-Tag noai e Content-Signal', async () => {
    const { call } = setup({ upstream: html });
    const r = await call('https://meusite.com.br/');
    expect(r.status).toBe(200);
    expect(r.headers.get('x-robots-tag')).toBe('noai, noimageai');
    expect(r.headers.get('content-signal')).toBe('search=yes, ai-train=no, ai-input=no');
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('robots.txt do seu domínio mantém as regras da origem e acrescenta os robôs de IA', async () => {
    const { call, rows, upstreamCalls } = setup({ upstream: (req) => (new URL(req.url).pathname === '/robots.txt' ? robots() : html()) });
    const r = await call('https://meusite.com.br/robots.txt');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/plain');
    const text = await r.text();
    expect(text.startsWith('User-agent: *\nAllow: /')).toBe(true);
    expect(text).toContain('User-agent: GPTBot\nDisallow: /');
    expect(text).toContain('User-agent: ClaudeBot\nDisallow: /');
    expect(text).toContain('User-agent: Claude-User\nDisallow: /');
    expect(text).toContain('User-agent: PerplexityBot\nDisallow: /');
    expect(text).toContain('User-agent: Google-Extended\nDisallow: /');
    expect(text).not.toContain('User-agent: Bytespider');
    expect(text).not.toContain('User-agent: Googlebot\n');
    // robôs de anúncio continuam podendo entrar
    expect(text).not.toContain('User-agent: AdsBot-Google');
    expect(text).not.toContain('User-agent: facebookexternalhit');
    // não passa pelo pipeline de decisão nem busca a página
    expect(rows).toHaveLength(0);
    expect(upstreamCalls).toEqual(['https://meusite.com.br/robots.txt']);
  });

  it('sem robots.txt na origem, devolve só o bloqueio de IA', async () => {
    const { call } = setup({ upstream: (req) => (new URL(req.url).pathname === '/robots.txt' ? new Response('not found', { status: 404 }) : html()) });
    const text = await (await call('https://meusite.com.br/robots.txt')).text();
    expect(text).toContain('User-agent: GPTBot\nDisallow: /');
    expect(text).not.toContain('not found');
  });

  it('com aiPolicy = allow o robots.txt é o da origem, sem bloqueio de IA', async () => {
    const cfg = defaultConfig({ ...CFG, aiPolicy: 'allow' });
    const { call } = setup({ cfg, upstream: (req) => (new URL(req.url).pathname === '/robots.txt' ? robots() : html()) });
    const text = await (await call('https://meusite.com.br/robots.txt')).text();
    expect(text).toBe('User-agent: *\nAllow: /\n');
  });

  it('host que não é seu não recebe o robots.txt de IA', async () => {
    const { call } = setup({ upstream: (req) => (new URL(req.url).pathname === '/robots.txt' ? robots() : html()) });
    const r = await call('https://clone.example/robots.txt');
    const text = await r.text();
    expect(text).toBe('User-agent: *\nAllow: /\n');
    expect(text).not.toContain('Escudo anti-IA');
    expect(r.headers.get('x-robots-tag')).toBeNull();
  });

  it('resposta que não é HTML não ganha cabeçalhos de IA', async () => {
    const { call } = setup({ upstream: () => new Response('{"a":1}', { status: 200, headers: { 'content-type': 'application/json' } }) });
    const r = await call('https://meusite.com.br/api.json');
    expect(r.headers.get('x-robots-tag')).toBeNull();
    expect(r.headers.get('content-signal')).toBeNull();
  });
});
