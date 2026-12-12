import { describe, expect, it } from 'vitest';
import {
  classifyOrigin,
  decide,
  evalCondition,
  MemoryLedger,
  parseCondition,
  parseConfig,
  replay,
  TRAFFIC_ORIGINS,
  type Rule,
} from '../src';
import { cfg, req } from './helpers';

const rule = (id: string, condition: unknown, action: Rule['action']): Rule => ({ id, name: id, action, condition: parseCondition(condition) });
const ANY_HOST = { field: 'host', op: 'contains', value: '.' };
const PAGE = 'https://seguro.example/p';
const SAFE = { 'clone.example': PAGE };
async function second(c = cfg(), over: Parameters<typeof req>[0] = {}) {
  const l = new MemoryLedger();
  await decide(req(over), c, l);
  return decide(req({ requestId: 'r2', ...over }), c, l);
}

describe('classifyOrigin: origem do tráfego pelos parâmetros', () => {
  it('clique vence; utm_source cobre o resto; ordem fixa meta → google → tiktok → outros', () => {
    expect(classifyOrigin('?fbclid=1')).toBe('meta');
    expect(classifyOrigin('?utm_source=IG')).toBe('meta');
    expect(classifyOrigin('?gclid=1')).toBe('google');
    expect(classifyOrigin('?utm_source=google')).toBe('google');
    expect(classifyOrigin('?ttclid=1')).toBe('tiktok');
    expect(classifyOrigin('utm_source=tiktok')).toBe('tiktok');
    expect(classifyOrigin('?utm_source=newsletter')).toBe('outros');
    expect(classifyOrigin('')).toBe('outros');
    expect(classifyOrigin('?fbclid=1&gclid=2&ttclid=3')).toBe('meta'); // empate: ordem fixa
    expect(classifyOrigin('?gclid=1&ttclid=3')).toBe('google');
  });
  it('só devolve valores da lista fechada', () => {
    for (const s of ['?a=b', '?fbclid', '?utm_source=%E0%A4%A', '??', '?utm_source=']) expect(TRAFFIC_ORIGINS).toContain(classifyOrigin(s));
  });
  it('o registro traz trafficOrigin e o replay o confere', async () => {
    const input = req({ path: '/?fbclid=F' });
    const record = await decide(input, cfg(), new MemoryLedger());
    expect(record.trafficOrigin).toBe('meta');
    expect((await replay({ input, record }, cfg())).ok).toBe(true);
    expect((await replay({ input, record: { ...record, trafficOrigin: 'google' } }, cfg())).ok).toBe(false);
  });
});

describe('regra: campo origin (do tráfego)', () => {
  it('eq, neq e in; só aceita os valores da lista', () => {
    expect(evalCondition(parseCondition({ field: 'origin', op: 'eq', value: 'meta' }), { origin: 'meta' })).toBe(true);
    expect(evalCondition(parseCondition({ field: 'origin', op: 'in', value: ['meta', 'google'] }), { origin: 'tiktok' })).toBe(false);
    for (const bad of [{ value: 'own' }, { value: 'clone' }, { op: 'in', value: ['meta', 'x'] }, { op: 'contains', value: 'me' }, { op: 'exists', value: undefined }]) {
      expect(() => parseCondition({ field: 'origin', op: 'eq', ...bad })).toThrow();
    }
  });
  it('no pipeline: regra origin=meta casa fbclid e não casa gclid', async () => {
    const c = cfg({ rules: [rule('m', { field: 'origin', op: 'eq', value: 'meta' }, 'COMPLETA')] });
    expect((await second(c, { path: '/?fbclid=F' })).rule).toBe('rule:m');
    expect((await second(c, { path: '/?gclid=G' })).reason).toBe('alloc_hit');
  });
});

describe('REDUZIDA = página segura (302 para safe_url): por regra, nunca pela alocação', () => {
  it('regra REDUZIDA com página segura: decisão REDUZIDA com location = safe_url, sem rcid, rateLimitApplied false', async () => {
    const r = await second(cfg({ safePages: SAFE, rules: [rule('r', ANY_HOST, 'REDUZIDA')] }));
    expect(r).toMatchObject({ decision: 'REDUZIDA', reason: 'rule', rule: 'rule:r', location: PAGE, rcid: null, rateLimitApplied: false });
    expect(r.obs.ruleId).toBe('r');
  });
  it('sem página segura para o host: COMPLETA safe_unavailable (nunca 404 nem 403)', async () => {
    const r = await second(cfg({ rules: [rule('r', ANY_HOST, 'REDUZIDA')] }));
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'safe_unavailable', rule: 'rule:r:safe_unavailable', location: null });
  });
  it('1º hit nunca na origem clone (own mudou: ver rules.test.ts, "regras na origem own")', async () => {
    const c = cfg({ safePages: SAFE, rules: [rule('r', ANY_HOST, 'REDUZIDA')] });
    expect((await decide(req(), c, new MemoryLedger())).reason).toBe('first_hit');
  });
  it('plataformas de anúncio nunca recebem REDUZIDA (nem por regra, nem por score): COMPLETA pela allowlist', async () => {
    const c = cfg({ safePages: SAFE, rules: [rule('r', ANY_HOST, 'REDUZIDA')] });
    for (const ua of ['facebookexternalhit/1.1', 'Mozilla/5.0 (compatible; Googlebot/2.1)', 'Mozilla/5.0 (compatible; AdsBot-Google)', 'Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)', 'Mozilla/5.0 (compatible; bingbot/2.0)']) {
      const r = await second(c, { headers: { 'user-agent': ua } });
      expect(r.decision, ua).toBe('COMPLETA');
      expect(r.reason, ua).toBe('allowlist');
    }
  });
  it('crawler de IA: página segura (302 para safe_url), ou COMPLETA safe_unavailable sem ela; nunca 403', async () => {
    const ia = { headers: { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' } };
    const com = await decide(req(ia), cfg({ safePages: SAFE }), new MemoryLedger());
    expect(com).toMatchObject({ decision: 'REDUZIDA', reason: 'ai_policy', rule: 'ai_policy_safe', location: PAGE, rcid: null });
    const sem = await decide(req(ia), cfg(), new MemoryLedger());
    expect(sem).toMatchObject({ decision: 'COMPLETA', reason: 'safe_unavailable', location: null });
  });
  it('allowlist por IP e ASN próprios nunca recebe REDUZIDA', async () => {
    const c = cfg({ safePages: SAFE, ownIps: ['203.0.113.0/24'], rules: [rule('r', ANY_HOST, 'REDUZIDA')] });
    expect((await second(c)).decision).not.toBe('REDUZIDA');
  });
  it('sem regra REDUZIDA, 200 requisições de retorno a 100% nunca produzem REDUZIDA (a alocação só decide COMPLETA e ENCAMINHAR)', async () => {
    const c = cfg({ safePages: SAFE });
    const l = new MemoryLedger();
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      for (const pass of ['a', 'b']) { // 1ª passada = 1º hit, 2ª = retorno do mesmo fingerprint
        const input = req({ requestId: `x${i}${pass}`, ip: `198.51.${i}.9`, path: `/?fbclid=${i}` });
        seen.add((await decide(input, c, l)).decision);
      }
    }
    expect([...seen].sort()).toEqual(['COMPLETA', 'ENCAMINHAR']);
  });
  it('REDUZIDA não consome vaga do teto e não é afetada pela pausa; ENCAMINHAR continua pausável', async () => {
    const paused = { paused: true, globalPct: 100, epoch: 1, hourlyCap: 0, ttlSec: 86400 };
    const red = await second(cfg({ safePages: SAFE, allocation: paused, rules: [rule('r', ANY_HOST, 'REDUZIDA')] }));
    expect(red).toMatchObject({ decision: 'REDUZIDA', obs: { capCount: null } });
    const enc = await second(cfg({ safePages: SAFE, allocation: paused, rules: [rule('r', ANY_HOST, 'ENCAMINHAR')] }));
    expect(enc.reason).toBe('alloc_paused');
  });
  it('replay reproduz a decisão REDUZIDA e acusa página segura removida do snapshot', async () => {
    const c = cfg({ safePages: SAFE, rules: [rule('r', ANY_HOST, 'REDUZIDA')] });
    const l = new MemoryLedger();
    await decide(req(), c, l);
    const input = req({ requestId: 'r2' });
    const record = await decide(input, c, l);
    expect((await replay({ input, record }, c)).ok).toBe(true);
    expect((await replay({ input, record }, { ...c, safePages: {} })).ok).toBe(false);
  });
});

describe('score alto = ferramenta: página segura já no 1º hit', () => {
  const BOT = { 'user-agent': 'python-requests/2.31', accept: '*/*' };
  it('no 1º hit, em clone: REDUZIDA com location, sem rcid e sem 429', async () => {
    const r = await decide(req({ headers: BOT }), cfg({ safePages: SAFE }), new MemoryLedger());
    expect(r.score).toBeGreaterThanOrEqual(85);
    expect(r).toMatchObject({ decision: 'REDUZIDA', reason: 'safe_score', rule: 'safe_score', location: PAGE, rcid: null, rateLimitApplied: false });
  });
  it('no próprio site também (1º hit)', async () => {
    const r = await decide(req({ host: 'meusite.com.br', headers: BOT }), cfg({ safePages: { 'meusite.com.br': PAGE } }), new MemoryLedger());
    expect(r).toMatchObject({ decision: 'REDUZIDA', origin: 'own', location: PAGE });
  });
  it('sem página segura: COMPLETA safe_unavailable', async () => {
    const r = await decide(req({ headers: BOT }), cfg(), new MemoryLedger());
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'safe_unavailable', rule: 'safe_score:safe_unavailable' });
  });
  it('humano (score baixo) no 1º hit segue recebendo a venda; plataforma NUNCA vai para a segura, mesmo com score alto', async () => {
    expect((await decide(req(), cfg({ safePages: SAFE }), new MemoryLedger())).reason).toBe('first_hit');
    const plat = await decide(req({ headers: { 'user-agent': 'facebookexternalhit/1.1' }, asn: 32934 }), cfg({ safePages: SAFE }), new MemoryLedger());
    expect(plat).toMatchObject({ decision: 'COMPLETA', reason: 'allowlist' });
  });
  it('allowlist própria/cliente vence a segurança por score: nunca REDUZIDA', async () => {
    const r = await decide(req({ headers: BOT }), cfg({ safePages: SAFE, ownIps: ['203.0.113.0/24'] }), new MemoryLedger());
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'allowlist' });
  });
  it('regra nunca sobrepõe as etapas 1 a 4: score alto fica com a página segura mesmo com regra COMPLETA que casa', async () => {
    const r = await decide(req({ headers: BOT }), cfg({ safePages: SAFE, rules: [rule('r', ANY_HOST, 'COMPLETA')] }), new MemoryLedger());
    expect(r.decision).toBe('REDUZIDA');
  });
});

describe('alocação por origem: menor entre global e origem', () => {
  const alloc = (globalPct: number, originPct?: Record<string, number>) => ({
    paused: false, globalPct, epoch: 1, hourlyCap: 1000, ttlSec: 86400, ...(originPct ? { originPct } : {}),
  });
  it('origem em 0 zera só ela; as outras seguem o global', async () => {
    const c = cfg({ allocation: alloc(100, { meta: 0 }) });
    const meta = await second(c, { path: '/?fbclid=F' });
    expect(meta).toMatchObject({ reason: 'bucket_out', effectivePct: 0 });
    expect((await second(c, { path: '/?gclid=G' })).reason).toBe('alloc_hit');
    expect((await second(c, { path: '/?x=1' })).reason).toBe('alloc_hit'); // outros: sem teto próprio
  });
  it('origem acima do global não passa do global (vale o menor)', async () => {
    const r = await second(cfg({ allocation: alloc(30, { meta: 90 }) }), { path: '/?fbclid=F' });
    expect(r.effectivePct).toBe(30);
    const r2 = await second(cfg({ allocation: alloc(90, { meta: 30 }) }), { path: '/?fbclid=F' });
    expect(r2.effectivePct).toBe(30);
  });
  it('sem originPct, o global manda (comportamento da fase 1)', async () => {
    expect((await second(cfg({ allocation: alloc(55) }))).effectivePct).toBe(55);
  });
});

describe('parseConfig: originPct', () => {
  const good = { version: 'v', ownHosts: ['rec.example'], recoveryUrl: 'https://rec.example/' };
  it('variant saiu: a chave é ignorada em silêncio (snapshots antigos continuam carregando) e não existe na config', () => {
    const issues: string[] = [];
    const c = parseConfig({ ...good, variant: { param: 'dv', value: 'r' } }, (m) => issues.push(m));
    expect(c).not.toBeNull();
    expect('variant' in (c as object)).toBe(false);
    expect(issues).toEqual([]);
  });
  it('originPct: clampa 0-100, ignora origem desconhecida e valor não numérico', () => {
    const c = parseConfig({ ...good, allocation: { globalPct: 50, originPct: { meta: 120, google: -5, tiktok: 'x', inventada: 10 } } });
    expect(c?.allocation.originPct).toEqual({ meta: 100, google: 0 });
    expect(parseConfig({ ...good, allocation: { globalPct: 50 } })?.allocation.originPct).toBeUndefined();
  });
});
