import { describe, expect, it } from 'vitest';
import { classifyAdLibrary, decide, isSafeHost, parseBeacon, safePageFor, FailingLedger, spinKey, LedgerError, MAX_RULES, MemoryLedger, parseCondition, parseConfig, replay, RULE_FIELDS, type Rule } from '../src';
import { cfg, req } from './helpers';

const rule = (id: string, condition: unknown, action: Rule['action'] = 'ENCAMINHAR'): Rule => ({
  id,
  name: id,
  action,
  condition: parseCondition(condition),
});
const ANY_HOST = { field: 'host', op: 'contains', value: '.' };
const BOT = { 'user-agent': 'python-requests/2.31', accept: '*/*' }; // score 100: >= SAFE_SCORE (85) vai para a página segura antes das regras
const MID = { weights: { hints_inconsistent: 0 } }; // com BOT: score 70 (>= rate limit, < SAFE_SCORE): chega nas regras

/** 1º hit descartado, devolve o 2º (retorno do mesmo fingerprint). */
async function second(c = cfg(), over: Parameters<typeof req>[0] = {}, l = new MemoryLedger()) {
  await decide(req(over), c, l);
  return decide(req({ requestId: 'r2', ...over }), c, l);
}

describe('regras no pipeline: ordem e escopo', () => {
  it('BUG 1: score existe quando a regra roda. Condição score >= 70 casa num request de score 100', async () => {
    const c = cfg({ ...MID, rules: [rule('r-score', { field: 'score', op: 'gte', value: 70 }, 'COMPLETA')] });
    const r = await second(c, { headers: BOT });
    expect(r.score).toBeGreaterThanOrEqual(70);
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'rule', rule: 'rule:r-score' });
    expect(r.obs.ruleId).toBe('r-score');
    // navegador comum (score baixo): a mesma regra não casa e a alocação decide
    const b = await second(c);
    expect(b.score).toBeLessThan(70);
    expect(b.reason).toBe('alloc_hit');
  });

  it('regra que casa isenta do rate limit: o veredito FICA rate_limit e rateLimitApplied vira false', async () => {
    const sem = await second(cfg(MID), { headers: BOT });
    expect(sem).toMatchObject({ policy: { action: 'rate_limit' }, rateLimitApplied: true });
    const com = await second(cfg({ ...MID, rules: [rule('r1', { field: 'score', op: 'gte', value: 70 }, 'COMPLETA')] }), { headers: BOT });
    expect(com).toMatchObject({ reason: 'rule', policy: { action: 'rate_limit' }, rateLimitApplied: false });
  });

  it('rateLimitApplied: true em todo registro sem regra, exceto own (bloqueio, allowlist, alocação)', async () => {
    expect((await second(cfg())).rateLimitApplied).toBe(true);
    expect((await decide(req({ host: 'meusite.com.br' }), cfg(), new MemoryLedger())).rateLimitApplied).toBe(false);
    expect((await second(cfg(), { headers: { 'user-agent': 'facebookexternalhit/1.1' } })).rateLimitApplied).toBe(true);
  });

  it('replay acusa rateLimitApplied adulterado e aceita registro antigo sem o campo (= true)', async () => {
    const c = cfg();
    const l = new MemoryLedger();
    await decide(req(), c, l);
    const input = req({ requestId: 'r2' });
    const record = await decide(input, c, l);
    expect((await replay({ input, record: { ...record, rateLimitApplied: false } }, c)).ok).toBe(false);
    const { rateLimitApplied: _drop, ...old } = record;
    expect((await replay({ input, record: old as typeof record }, c)).ok).toBe(true);
  });

  it('1º hit: regra nunca vale, qualquer ação (invariante do primeiro hit, clone incluso)', async () => {
    for (const action of ['ENCAMINHAR', 'COMPLETA'] as const) {
      const r = await decide(req(), cfg({ rules: [rule('r1', ANY_HOST, action)] }), new MemoryLedger());
      expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'first_hit', location: null });
      expect(r.obs.ruleId).toBeUndefined();
    }
  });

  it('retorno: ENCAMINHAR por regra tem location, rcid gerado e atribuição propagada', async () => {
    const r = await second(cfg({ rules: [rule('r1', ANY_HOST)] }, 0), { path: '/?utm_source=fb' }); // alocação em 0%: só a regra encaminha
    expect(r).toMatchObject({ decision: 'ENCAMINHAR', reason: 'rule', rule: 'rule:r1' });
    expect(r.rcid).toBe(new URL(r.location!).searchParams.get('rcid'));
    expect(new URL(r.location!).searchParams.get('utm_source')).toBe('fb');
  });

  it('chegada no host de recuperação (own) com rcid válido: o rcid é adotado e a regra que casa em tudo vale (1º e 2º hit)', async () => {
    const rcid = 'rc_lx3k9z1a2b';
    const c = cfg({ rules: [rule('r1', ANY_HOST, 'COMPLETA')] });
    const l = new MemoryLedger();
    const input = req({ host: 'rec.example', path: `/lp?rcid=${rcid}` });
    const rows = [await decide(input, c, l), await decide({ ...input, requestId: 'r2' }, c, l)];
    for (const r of rows) {
      expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'rule', rule: 'rule:r1', origin: 'own', location: null, rcid });
    }
  });

  it('primeira regra que casa vence; regra que não casa cai na alocação', async () => {
    const c = cfg({
      rules: [
        rule('nao-casa', { field: 'host', op: 'eq', value: 'outro.com' }),
        rule('a', { field: 'path', op: 'contains', value: '/lp' }, 'COMPLETA'),
        rule('b', ANY_HOST),
      ],
    });
    expect(await second(c, { path: '/lp' })).toMatchObject({ reason: 'rule', rule: 'rule:a', decision: 'COMPLETA' });
    expect(await second(c, { path: '/x' })).toMatchObject({ reason: 'rule', rule: 'rule:b', decision: 'ENCAMINHAR' });
    expect(await second(cfg({ rules: [rule('nao-casa', { field: 'host', op: 'eq', value: 'outro.com' })] }))).toMatchObject({ reason: 'alloc_hit' });
  });

  it('bloqueio de IA e allowlist vêm ANTES: regra não desbloqueia nem tira plataforma da allowlist', async () => {
    const c = cfg({ safePages: { 'clone.example': 'https://seguro.example/p' }, rules: [rule('r1', ANY_HOST)] });
    const ai = await second(c, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' } });
    expect(ai).toMatchObject({ decision: 'REDUZIDA', reason: 'ai_policy', policy: { action: 'block' } });
    const al = await second(c, { headers: { 'user-agent': 'facebookexternalhit/1.1' } });
    expect(al.reason).toBe('allowlist');
  });

  it('pausa vale contra regra ENCAMINHAR; regra COMPLETA segue valendo', async () => {
    const paused = { allocation: { paused: true, globalPct: 100, epoch: 1, hourlyCap: 1000, ttlSec: 86400 } };
    const r = await second(cfg({ ...paused, rules: [rule('r1', ANY_HOST)] }));
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'alloc_paused', location: null });
    const c = await second(cfg({ ...paused, rules: [rule('r1', ANY_HOST, 'COMPLETA')] }));
    expect(c.reason).toBe('rule');
  });

  it('regra ENCAMINHAR sem recoveryUrl https utilizável: COMPLETA no_destination, nunca 302 sem destino', async () => {
    const r = await second(cfg({ recoveryUrl: 'http://x/', rules: [rule('r1', ANY_HOST)] }));
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'no_destination', location: null, rcid: null });
  });

  it('ledger fora: regra não roda, abre para COMPLETA ledger_error', async () => {
    const r = await decide(req(), cfg({ rules: [rule('r1', ANY_HOST)] }), new FailingLedger('LEDGER_DOWN'));
    expect(r.reason).toBe('ledger_error');
  });

  it('replay reproduz a decisão por regra e acusa regra removida do snapshot', async () => {
    const c = cfg({ rules: [rule('r1', ANY_HOST)] });
    const l = new MemoryLedger();
    await decide(req(), c, l);
    const input = req({ requestId: 'r2' });
    const record = await decide(input, c, l);
    expect(record.reason).toBe('rule');
    expect((await replay({ input, record }, c)).ok).toBe(true);
    const sem = await replay({ input, record }, { ...c, rules: [] });
    expect(sem.ok).toBe(false);
  });
});

describe('regras: ausência de campo', () => {
  it('neq exige campo presente: request sem country NÃO casa neq BR; com country diferente casa', async () => {
    const c = cfg({ rules: [rule('nbr', { field: 'country', op: 'neq', value: 'BR' }, 'COMPLETA')] });
    expect((await second(c)).reason).toBe('alloc_hit'); // sem country: não casa
    expect((await second(c, { country: 'US' })).rule).toBe('rule:nbr');
    expect((await second(c, { country: 'BR' })).reason).toBe('alloc_hit');
  });
  it('exists e missing; "ausente ou diferente" se escreve com any[missing, neq]', async () => {
    const miss = cfg({ rules: [rule('m', { field: 'country', op: 'missing' }, 'COMPLETA')] });
    expect((await second(miss)).rule).toBe('rule:m');
    expect((await second(miss, { country: 'BR' })).reason).toBe('alloc_hit');
    const ex = cfg({ rules: [rule('e', { field: 'country', op: 'exists' }, 'COMPLETA')] });
    expect((await second(ex, { country: 'BR' })).rule).toBe('rule:e');
    expect((await second(ex)).reason).toBe('alloc_hit');
    const both = cfg({ rules: [rule('x', { any: [{ field: 'country', op: 'missing' }, { field: 'country', op: 'neq', value: 'BR' }] }, 'COMPLETA')] });
    expect((await second(both)).rule).toBe('rule:x');
    expect((await second(both, { country: 'BR' })).reason).toBe('alloc_hit');
  });
  it('exists/missing não aceitam valor; string vazia conta como ausente', () => {
    expect(() => parseCondition({ field: 'country', op: 'exists', value: 'x' })).toThrow(/não leva valor/);
    expect(parseCondition({ field: 'country', op: 'missing' })).toEqual({ field: 'country', op: 'missing' });
  });
});

describe('regra ENCAMINHAR respeita hourlyCap', () => {
  const capped = (hourlyCap: number) => ({ allocation: { paused: false, globalPct: 0, epoch: 1, hourlyCap, ttlSec: 86400 } });
  it('estourou o teto: degrada para COMPLETA hourly_cap; antes disso encaminha', async () => {
    const c = cfg({ ...capped(1), rules: [rule('r1', ANY_HOST)] });
    const l = new MemoryLedger();
    await decide(req({ ip: '203.0.113.10' }), c, l); // 1º hit
    const a = await decide(req({ requestId: 'a' }), c, l);
    const b = await decide(req({ requestId: 'b' }), c, l);
    expect(a).toMatchObject({ decision: 'ENCAMINHAR', reason: 'rule', obs: { capCount: 1 } });
    expect(b).toMatchObject({ decision: 'COMPLETA', reason: 'hourly_cap', location: null, rcid: null, rule: 'rule:r1:hourly_cap', obs: { capCount: 2 } });
  });
  it('hourlyCap 0: regra ENCAMINHAR nunca encaminha', async () => {
    const r = await second(cfg({ ...capped(0), rules: [rule('r1', ANY_HOST)] }));
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'hourly_cap' });
  });
  it('o contador é o mesmo da alocação por bucket (spin:clone:hora)', async () => {
    const c = cfg({ allocation: { paused: false, globalPct: 100, epoch: 1, hourlyCap: 1, ttlSec: 86400 }, rules: [rule('r1', { field: 'path', op: 'contains', value: '/regra' })] });
    const l = new MemoryLedger();
    await decide(req(), c, l);
    expect((await decide(req({ requestId: 'a', path: '/x' }), c, l)).reason).toBe('alloc_hit'); // por bucket, consome a vaga
    expect((await decide(req({ requestId: 'b', path: '/regra' }), c, l)).reason).toBe('hourly_cap'); // a regra já encontra o teto cheio
  });
  it('regra COMPLETA não consome vaga; bucket continua ignorado pela regra (globalPct 0 encaminha)', async () => {
    const c = cfg({ ...capped(1), rules: [rule('c', { field: 'path', op: 'contains', value: '/c' }, 'COMPLETA'), rule('e', ANY_HOST)] });
    const l = new MemoryLedger();
    await decide(req(), c, l);
    for (let i = 0; i < 3; i++) expect((await decide(req({ requestId: `c${i}`, path: '/c' }), c, l)).reason).toBe('rule');
    expect((await decide(req({ requestId: 'e', path: '/x' }), c, l)).decision).toBe('ENCAMINHAR');
  });
  it('regra COMPLETA que casa várias vezes não consome vaga: com hourlyCap 1 a alocação seguinte ainda encaminha', async () => {
    const c = cfg({
      allocation: { paused: false, globalPct: 100, epoch: 1, hourlyCap: 1, ttlSec: 86400 },
      rules: [rule('c', { field: 'path', op: 'contains', value: '/c' }, 'COMPLETA')],
    });
    const l = new MemoryLedger();
    await decide(req(), c, l); // 1º hit
    for (let i = 0; i < 5; i++) {
      const r = await decide(req({ requestId: `c${i}`, path: '/c' }), c, l);
      expect(r).toMatchObject({ reason: 'rule', decision: 'COMPLETA', obs: { capCount: null } });
    }
    const next = await decide(req({ requestId: 'x', path: '/x' }), c, l);
    expect(next).toMatchObject({ decision: 'ENCAMINHAR', reason: 'alloc_hit', obs: { capCount: 1 } });
  });

  it('regra e alocação usam a MESMA chave do teto (spinKey da origem do request), nada fixo', async () => {
    const c = cfg({
      allocation: { paused: false, globalPct: 100, epoch: 1, hourlyCap: 10, ttlSec: 86400 },
      rules: [rule('r', { field: 'path', op: 'contains', value: '/regra' })],
    });
    const l = new MemoryLedger();
    const first = req();
    await decide(first, c, l);
    const viaBucket = await decide(req({ requestId: 'a', path: '/x' }), c, l);
    const viaRule = await decide(req({ requestId: 'b', path: '/regra' }), c, l);
    expect([viaBucket.reason, viaRule.reason]).toEqual(['alloc_hit', 'rule']);
    const key = spinKey(viaBucket.origin, first.ts);
    expect(l.peek(key)).toBe(2); // as duas vagas caíram no mesmo contador
    expect(viaRule.obs.capCount).toBe(2);
    expect(viaRule.origin).toBe(viaBucket.origin);
  });

  it('ledger fora na hora de tomar a vaga: abre para COMPLETA ledger_error', async () => {
    const l = new MemoryLedger();
    await decide(req(), cfg({ rules: [rule('r1', ANY_HOST)] }), l);
    const flaky = { touch: l.touch.bind(l), incr: () => Promise.reject(new LedgerError('LEDGER_TIMEOUT')) };
    const r = await decide(req({ requestId: 'x' }), cfg({ rules: [rule('r1', ANY_HOST)] }), flaky);
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'ledger_error', obs: { error: 'LEDGER_TIMEOUT' } });
  });
});

describe('regras por aparelho (device)', () => {
  const IPHONE = { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1', 'accept-language': 'pt-BR,pt;q=0.9' };
  const MAC = { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15', 'accept-language': 'pt-BR,pt;q=0.9' };
  const c = cfg({ rules: [rule('mob', { field: 'device', op: 'eq', value: 'mobile' }, 'COMPLETA')] });
  it('celular casa device=mobile; desktop não casa', async () => {
    expect((await second(c, { headers: IPHONE })).rule).toBe('rule:mob');
    expect((await second(c, { headers: MAC })).reason).toBe('alloc_hit');
  });
  it('Client Hint sec-ch-ua-mobile ?1 conta como celular', async () => {
    const r = await second(c, { headers: { ...MAC, 'sec-ch-ua-mobile': '?1' } });
    expect(r.rule).toBe('rule:mob');
  });
  it('valores válidos: só desktop e mobile; operador gt é recusado', () => {
    expect(() => parseCondition({ field: 'device', op: 'eq', value: 'tablet' })).toThrow(/device/);
    expect(() => parseCondition({ field: 'device', op: 'gt', value: 'mobile' })).toThrow(/não vale/);
    expect(() => parseCondition({ field: 'device', op: 'in', value: ['desktop', 'mobile'] })).not.toThrow();
  });
  it('combina com outro campo (celular E origem meta)', async () => {
    const cc = cfg({ rules: [rule('m', { all: [{ field: 'device', op: 'eq', value: 'mobile' }, { field: 'origin', op: 'eq', value: 'meta' }] }, 'COMPLETA')] });
    expect((await second(cc, { headers: IPHONE, path: '/?fbclid=1' })).rule).toBe('rule:m');
    expect((await second(cc, { headers: IPHONE, path: '/' })).reason).toBe('alloc_hit');
  });
});

describe('biblioteca de anúncios (library)', () => {
  const FB = 'https://www.facebook.com/';
  it('classificador: domínio próprio do Google/TikTok, Facebook só com caminho ou macro crua', () => {
    expect(classifyAdLibrary('https://adstransparency.google.com/', '')).toBe('google');
    expect(classifyAdLibrary('https://library.tiktok.com/ads', '')).toBe('tiktok');
    expect(classifyAdLibrary('https://ads.tiktok.com/business/creativecenter/inspiration', '')).toBe('tiktok');
    expect(classifyAdLibrary('https://www.facebook.com/ads/library/?id=1', '')).toBe('meta');
    expect(classifyAdLibrary(FB, '?utm_campaign={{campaign.name}}')).toBe('meta');
    expect(classifyAdLibrary(FB, '?utm_campaign=%7B%7Bcampaign.name%7D%7D')).toBe('meta');
  });
  it('NÃO marca: Facebook comum (feed) com utm já preenchido, sem referer, ou lixo', () => {
    expect(classifyAdLibrary(FB, '?fbclid=abc&utm_campaign=black')).toBeNull();
    expect(classifyAdLibrary(undefined, '?x={{ad.name}}')).toBeNull();
    expect(classifyAdLibrary('não é url', '')).toBeNull();
    expect(classifyAdLibrary('https://ads.tiktok.com/', '')).toBeNull();
    expect(classifyAdLibrary('https://example.com/', '?x={{ad.name}}')).toBeNull();
  });
  const c = cfg({ rules: [rule('lib', { field: 'library', op: 'exists' }, 'COMPLETA')] });
  it('regra exists casa quem veio da biblioteca; quem veio do feed segue a alocação', async () => {
    const lib = await second(c, { headers: { referer: FB, 'accept-language': 'pt-BR' }, path: '/?utm_campaign={{campaign.name}}' });
    expect(lib.rule).toBe('rule:lib');
    const feed = await second(c, { headers: { referer: FB, 'accept-language': 'pt-BR' }, path: '/?fbclid=1' });
    expect(feed.reason).toBe('alloc_hit');
  });
  it('crawler da Meta com referer do Facebook e macro crua continua COMPLETA pela allowlist, antes da regra', async () => {
    const enc = cfg({ rules: [rule('lib', { field: 'library', op: 'exists' }, 'ENCAMINHAR')] });
    const r = await second(enc, { headers: { 'user-agent': 'facebookexternalhit/1.1', referer: FB }, path: '/?x={{ad.name}}' });
    expect(r.decision).toBe('COMPLETA');
    expect(r.reason).not.toBe('rule');
  });
  it('valida valores e operadores', () => {
    expect(() => parseCondition({ field: 'library', op: 'eq', value: 'pinterest' })).toThrow(/library/);
    expect(() => parseCondition({ field: 'library', op: 'gt', value: 'meta' })).toThrow(/não vale/);
    expect(() => parseCondition({ field: 'library', op: 'in', value: ['meta', 'google'] })).not.toThrow();
  });
});

describe('ação REDIRECIONAR', () => {
  const META = { field: 'origin', op: 'eq', value: 'meta' };
  const R = (target = 'https://dest.example/x') => ({ ...rule('red', META, 'REDIRECIONAR'), target });
  it('own, 1º hit: ENCAMINHAR com location do destino e rcid só no registro', async () => {
    const r = await decide(req({ host: 'meusite.com.br', path: '/?fbclid=1&utm_campaign=a' }), cfg({ rules: [R()] }), new MemoryLedger());
    expect(r).toMatchObject({ decision: 'ENCAMINHAR', reason: 'rule', rule: 'rule:red', origin: 'own' });
    expect(r.rcid).toMatch(/^rc_/);
    const u = new URL(r.location!);
    expect(u.origin + u.pathname).toBe('https://dest.example/x');
    expect([u.searchParams.get('fbclid'), u.searchParams.get('utm_campaign'), u.searchParams.get('dvr')]).toEqual(['1', 'a', '1']);
    expect(u.searchParams.has('rcid')).toBe(false);
  });
  it('clone: segue a regra do 1º hit (só no retorno)', async () => {
    const c = cfg({ rules: [R()] });
    const l = new MemoryLedger();
    const first = await decide(req({ path: '/?fbclid=1' }), c, l);
    expect(first.decision).toBe('COMPLETA');
    const again = await decide(req({ requestId: 'r2', path: '/?fbclid=1' }), c, l);
    expect(again).toMatchObject({ decision: 'ENCAMINHAR', reason: 'rule' });
  });
  it('anti-laço: com dvr=2 (dois saltos feitos) a regra REDIRECIONAR não vale; outras regras valem', async () => {
    const r = await decide(req({ host: 'meusite.com.br', path: '/?fbclid=1&dvr=2' }), cfg({ rules: [R()] }), new MemoryLedger());
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'own_host' });
  });
  it('ignora pausa e teto 0 da alocação', async () => {
    const c = cfg({ rules: [R()], allocation: { paused: true, globalPct: 0, epoch: 1, hourlyCap: 0, ttlSec: 86400 } });
    const r = await decide(req({ host: 'meusite.com.br', path: '/?fbclid=1' }), c, new MemoryLedger());
    expect(r.decision).toBe('ENCAMINHAR');
  });
  it('config: REDIRECIONAR sem target https é descartada com aviso; target vem junto no snapshot', () => {
    const issues: string[] = [];
    const base = { version: 'v', ownHosts: ['a.com'], recoveryUrl: 'https://a.com/r' };
    const bad = parseConfig({ ...base, rules: [{ id: 'x', name: 'x', action: 'REDIRECIONAR', condition: META }, { id: 'y', name: 'y', action: 'REDIRECIONAR', target: 'http://x.com', condition: META }] }, (m) => issues.push(m));
    expect(bad?.rules).toEqual([]);
    expect(issues).toHaveLength(2);
    const ok = parseConfig({ ...base, rules: [{ id: 'z', name: 'z', action: 'REDIRECIONAR', target: 'https://x.com/p', condition: META }] }, () => undefined);
    expect(ok?.rules[0]).toMatchObject({ action: 'REDIRECIONAR', target: 'https://x.com/p' });
  });
});

describe('página alternativa (safePages)', () => {
  const base = { version: 'v', ownHosts: ['a.com', 'b.com'], recoveryUrl: 'https://a.com/r' };
  it('config válida: página segura https num host safe, que não é próprio', () => {
    const c = parseConfig({ ...base, safeHosts: ['seguro.example'], safePages: { 'a.com': 'https://seguro.example/p', 'WWW.b.com': 'https://x.seguro.example/q' } });
    expect(c?.safeHosts).toEqual(['seguro.example']);
    expect(c?.safePages).toEqual({ 'a.com': 'https://seguro.example/p', 'b.com': 'https://x.seguro.example/q' });
  });
  it('violação é ConfigError na carga: host fora de safe, http, host que não é próprio, URL ruim', () => {
    const t = (extra: Record<string, unknown>) => () => parseConfig({ ...base, ...extra });
    expect(t({ safeHosts: ['seguro.example'], safePages: { 'a.com': 'https://x.example/p' } })).toThrow(/não é um domínio do tipo safe/);
    expect(t({ safeHosts: ['seguro.example'], safePages: { 'a.com': 'http://seguro.example/p' } })).toThrow(/https/);
    expect(t({ safeHosts: ['seguro.example'], safePages: { 'outro.com': 'https://seguro.example/p' } })).toThrow(/não está em ownHosts/);
    expect(t({ safeHosts: ['seguro.example'], safePages: { 'a.com': 'lixo' } })).toThrow(/URL inválida/);
    expect(t({ safePages: { 'a.com': 'https://seguro.example/p' } })).toThrow(/não é um domínio do tipo safe/);
  });
  it('host safe nunca entra em ownHosts: igual, subdomínio nos dois sentidos', () => {
    expect(() => parseConfig({ ...base, safeHosts: ['a.com'] })).toThrow(/nunca é próprio/);
    expect(() => parseConfig({ ...base, safeHosts: ['seguro.a.com'] })).toThrow(/nunca é próprio/);
    expect(() => parseConfig({ ...base, ownHosts: ['a.com', 'x.seguro.example'], safeHosts: ['seguro.example'] })).toThrow(/nunca é próprio/);
  });
  it('recoveryUrl continua exigindo host em ownHosts (host safe não serve)', () => {
    expect(() => parseConfig({ ...base, safeHosts: ['seguro.example'], recoveryUrl: 'https://seguro.example/r' })).toThrow(/ownHosts/);
  });
  it('isSafeHost e parseBeacon: host safe é lixo, como o próprio', () => {
    expect(isSafeHost({ safeHosts: ['seguro.example'] }, 'x.seguro.example')).toBe(true);
    expect(isSafeHost({ safeHosts: ['seguro.example'] }, 'a.com')).toBe(false);
    const body = JSON.stringify({ v: 3, host: 'seguro.example', b: 10, d: 0, r: 0, tz: 'UTC', sw: 390, atr: '' });
    expect(parseBeacon(body, { minVersion: 1, ownHosts: ['a.com'], safeHosts: ['seguro.example'] })).toEqual({ ok: false, reason: 'safe_host' });
    expect(parseBeacon(body, { minVersion: 1, ownHosts: ['a.com'] })).toMatchObject({ ok: true });
  });
  it('safePageFor: host exato, subdomínio e o mais específico; sem entrada = null', () => {
    const d = { safePages: { 'a.com': 'https://x/1', 'loja.a.com': 'https://x/2' } };
    expect(safePageFor(d, 'a.com')).toBe('https://x/1');
    expect(safePageFor(d, 'www.a.com')).toBe('https://x/1');
    expect(safePageFor(d, 'loja.a.com')).toBe('https://x/2');
    expect(safePageFor(d, 'b.loja.a.com')).toBe('https://x/2');
    expect(safePageFor(d, 'zona.com')).toBeNull();
    expect(safePageFor(d, 'nota.com')).toBeNull();
  });
  it('cópia (host que não é próprio) usa a página segura do domínio da recuperação; host próprio sem página não herda', () => {
    const c = { ownHosts: ['a.com', 'b.com'], recoveryUrl: 'https://a.com/rec', safePages: { 'a.com': 'https://s.example/a' } };
    expect(safePageFor(c, 'clone.exemplo')).toBe('https://s.example/a');
    expect(safePageFor(c, 'b.com')).toBeNull();
    expect(safePageFor({ ...c, safePages: {} }, 'clone.exemplo')).toBeNull();
  });
  it('REDUZIDA = página segura só existe para o host que a tem; outro host: COMPLETA safe_unavailable', async () => {
    const r = [rule('t', ANY_HOST, 'REDUZIDA')];
    const comPagina = cfg({ rules: r, safePages: { 'meusite.com.br': 'https://x.example/sem-preco' } });
    expect(await decide(req({ host: 'meusite.com.br' }), comPagina, new MemoryLedger())).toMatchObject({ decision: 'REDUZIDA', location: 'https://x.example/sem-preco' });
    const outroHost = cfg({ rules: r, safePages: { 'outro.com': 'https://x.example/sem-preco' } });
    expect((await decide(req({ host: 'meusite.com.br' }), outroHost, new MemoryLedger())).reason).toBe('safe_unavailable');
  });
});

describe('visão de teste (__v) em host próprio', () => {
  const PAGE = 'https://seguro.example/p';
  const SAFE = { 'meusite.com.br': PAGE };
  const own = (path: string, c: ReturnType<typeof cfg>, extra: Parameters<typeof req>[0] = {}) =>
    decide(req({ host: 'meusite.com.br', path, ...extra }), c, new MemoryLedger());
  it('__v=2 manda para a página segura (302); sem ela cai em COMPLETA safe_unavailable', async () => {
    expect(await own('/?__v=2', cfg({ safePages: SAFE }))).toMatchObject({ decision: 'REDUZIDA', reason: 'preview', rule: 'preview:reduced', location: PAGE, rcid: null });
    expect(await own('/?__v=2', cfg())).toMatchObject({ decision: 'COMPLETA', reason: 'safe_unavailable' });
  });
  it('__v=1 força COMPLETA mesmo com regra que casaria (inclusive REDIRECIONAR)', async () => {
    const c = cfg({ safePages: SAFE, rules: [{ ...rule('r', ANY_HOST, 'REDIRECIONAR'), target: 'https://b.example/x' }] });
    expect((await own('/', c)).decision).toBe('ENCAMINHAR');
    expect(await own('/?__v=1', c)).toMatchObject({ decision: 'COMPLETA', reason: 'preview', location: null });
  });
  it('só 1 e 2 valem; outro valor segue o fluxo normal', async () => {
    for (const v of ['3', '', 'x', '01']) expect((await own(`/?__v=${v}`, cfg({ safePages: SAFE }))).reason).toBe('own_host');
  });
  it('em clone não faz nada: __v=2 não vira REDUZIDA', async () => {
    const r = await decide(req({ path: '/?__v=2' }), cfg({ safePages: SAFE }), new MemoryLedger());
    expect(r.reason).not.toBe('preview');
  });
  it('plataforma de anúncio continua COMPLETA e crawler de IA vai para a página segura, com __v ou sem', async () => {
    const fb = await own('/?__v=2', cfg({ safePages: SAFE }), { headers: { 'user-agent': 'facebookexternalhit/1.1' } });
    expect(fb).toMatchObject({ decision: 'COMPLETA', reason: 'allowlist' });
    const ai = await own('/?__v=1', cfg({ safePages: SAFE }), { headers: { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' } });
    expect(ai).toMatchObject({ decision: 'REDUZIDA', reason: 'ai_policy', location: PAGE });
  });
  it('ferramenta (score alto) não escapa com __v=1: a segurança por score vem antes do teste', async () => {
    const r = await own('/?__v=1', cfg({ safePages: SAFE }), { headers: { 'user-agent': 'python-requests/2.31', accept: '*/*' } });
    expect(r).toMatchObject({ decision: 'REDUZIDA', reason: 'safe_score' });
  });
});

describe('escopo por caminho (scope)', () => {
  const sc = (scope: string | undefined, action: Rule['action'] = 'COMPLETA'): Rule => ({ ...rule('e', ANY_HOST, action), ...(scope ? { scope } : {}) });
  const on = async (scope: string | undefined, path: string) =>
    (await decide(req({ host: 'meusite.com.br', path }), cfg({ rules: [sc(scope)] }), new MemoryLedger())).reason;
  it('com escopo, só vale no caminho e abaixo dele', async () => {
    expect(await on('/oferta', '/oferta')).toBe('rule');
    expect(await on('/oferta', '/oferta/passo-2')).toBe('rule');
    expect(await on('/oferta', '/oferta?x=1')).toBe('rule');
    expect(await on('/oferta', '/obrigado')).toBe('own_host');
  });
  it('fronteira de segmento: /oferta não cobre /oferta2', async () => {
    expect(await on('/oferta', '/oferta2')).toBe('own_host');
    expect(await on('/oferta/', '/oferta')).toBe('rule');
  });
  it('sem escopo (ou "/") vale no site inteiro', async () => {
    expect(await on(undefined, '/qualquer/coisa')).toBe('rule');
    expect(await on('/', '/qualquer/coisa')).toBe('rule');
  });
  it('escopo vale também em clone (no retorno) e para REDIRECIONAR', async () => {
    const c = cfg({ rules: [{ ...rule('r', ANY_HOST, 'REDIRECIONAR'), target: 'https://b.example/x', scope: '/oferta' }] });
    const l = new MemoryLedger();
    await decide(req({ requestId: 'a', path: '/obrigado' }), c, l);
    expect((await decide(req({ requestId: 'b', path: '/obrigado' }), c, l)).reason).not.toBe('rule');
    expect((await decide(req({ requestId: 'c', path: '/oferta' }), c, l)).reason).toBe('rule');
  });
  it('config: escopo inválido descarta SÓ a regra, com aviso; válido passa', () => {
    const issues: string[] = [];
    const base = { version: 'v', ownHosts: ['a.com'], recoveryUrl: 'https://a.com/r' };
    const mk = (id: string, scope: unknown) => ({ id, name: id, action: 'COMPLETA', condition: ANY_HOST, scope });
    const c = parseConfig({ ...base, rules: [mk('1', 'oferta'), mk('2', '/a?b=1'), mk('3', '/a b'), mk('4', '/' + 'x'.repeat(200)), mk('5', 7), mk('6', '/ok')] }, (m) => issues.push(m));
    expect(c?.rules.map((r) => r.id)).toEqual(['6']);
    expect(issues).toHaveLength(5);
    expect(c?.rules[0]?.scope).toBe('/ok');
  });
});

describe('regras: campos só de entrada', () => {
  it('lista fechada, sem campos de saída nem origin', () => {
    expect([...RULE_FIELDS]).toEqual(['country', 'asn', 'host', 'path', 'score', 'origin', 'device', 'library']);
    for (const f of ['decision', 'reason', 'rule', 'policy_action', 'action']) {
      expect(() => parseCondition({ field: f, op: 'eq', value: 'x' })).toThrow(/campo desconhecido/);
    }
  });
  it('country e asn avaliam a entrada do request', async () => {
    const c = cfg({ rules: [rule('br', { field: 'country', op: 'eq', value: 'BR' }, 'COMPLETA'), rule('asn', { field: 'asn', op: 'eq', value: 64500 }, 'COMPLETA')] });
    expect((await second(c, { country: 'BR' })).rule).toBe('rule:br');
    expect((await second(c, { country: 'US' })).rule).toBe('rule:asn');
    expect((await second(c, { country: 'US', asn: 1 })).reason).toBe('alloc_hit');
  });
});

describe('parseConfig: regra malformada invalida só ela', () => {
  const good = { version: 'v1', ownHosts: ['rec.example'], recoveryUrl: 'https://rec.example/' };
  const ok = { id: 'ok', name: 'ok', action: 'COMPLETA', condition: { field: 'host', op: 'eq', value: 'a.com' } };

  it('mantém as boas na ordem, descarta as ruins e reporta cada uma', () => {
    const issues: string[] = [];
    const c = parseConfig(
      {
        ...good,
        rules: [
          { ...ok, id: 'a' },
          { ...ok, id: 'b', condition: { field: 'decision', op: 'eq', value: 'x' } }, // campo de saída
          { ...ok, id: 'c', action: 'XYZ' },
          { ...ok, id: 'd', condition: { all: [] } },
          'lixo',
          { ...ok, id: 'e' },
        ],
      },
      (m) => issues.push(m),
    );
    expect(c?.rules.map((r) => r.id)).toEqual(['a', 'e']);
    expect(issues).toHaveLength(4);
    expect(issues.join('|')).toMatch(/rules\[1\] \(b\).*campo desconhecido/);
  });
  it('rules ausente = lista vazia sem aviso; rules que não é lista = aviso e vazia', () => {
    const issues: string[] = [];
    expect(parseConfig(good, (m) => issues.push(m))?.rules).toEqual([]);
    expect(issues).toEqual([]);
    expect(parseConfig({ ...good, rules: 'x' }, (m) => issues.push(m))?.rules).toEqual([]);
    expect(issues).toHaveLength(1);
  });
  it(`limite de ${MAX_RULES} regras`, () => {
    const issues: string[] = [];
    const rules = Array.from({ length: MAX_RULES + 5 }, (_, i) => ({ ...ok, id: `r${i}` }));
    expect(parseConfig({ ...good, rules }, (m) => issues.push(m))?.rules).toHaveLength(MAX_RULES);
    expect(issues).toHaveLength(1);
  });
});


describe('regras na origem own (próprio site)', () => {
  const OWN = 'meusite.com.br';
  const PAGE = 'https://seguro.example/p';
  // "espião" por país: score >= 85 vira página segura ANTES das regras (etapa 4), então a regra usa outro critério
  const SPY = { field: 'country', op: 'eq', value: 'XX' };
  const own = (over: Parameters<typeof req>[0] = {}) => req({ host: OWN, path: '/', ...over });
  const withRule = (action: Rule['action'], extra: Parameters<typeof cfg>[0] = {}) =>
    cfg({ safePages: { [OWN]: PAGE }, rules: [rule('espiao', SPY, action)], ...extra });

  it('espião (country XX), 1º hit em own: REDUZIDA para a página segura, sem tocar o ledger', async () => {
    const l = new MemoryLedger();
    const r = await decide(own({ country: 'XX' }), withRule('REDUZIDA'), l);
    expect(r).toMatchObject({ decision: 'REDUZIDA', reason: 'rule', rule: 'rule:espiao', origin: 'own', location: PAGE, rcid: null });
    expect(r.obs).toMatchObject({ touch: null, capCount: null, ruleId: 'espiao' });
  });

  it('comprador (outro país), 1º hit em own: COMPLETA own_host', async () => {
    const r = await decide(own({ country: 'BR' }), withRule('REDUZIDA'), new MemoryLedger());
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'own_host', rule: 'own_host' });
    expect(r.obs.ruleId).toBeUndefined();
  });

  it('2º hit em own com a regra casando: REDUZIDA também', async () => {
    const l = new MemoryLedger();
    const c = withRule('REDUZIDA');
    await decide(own({ country: 'XX' }), c, l);
    const r = await decide(own({ country: 'XX', requestId: 'r2' }), c, l);
    expect(r).toMatchObject({ decision: 'REDUZIDA', reason: 'rule', rule: 'rule:espiao' });
  });

  it('regra ENCAMINHAR em own: COMPLETA rule:<id>:own, sem location e teto intacto', async () => {
    const c = withRule('ENCAMINHAR', { allocation: { paused: false, globalPct: 100, epoch: 1, hourlyCap: 10, ttlSec: 86400 } });
    const l = new MemoryLedger();
    const input = own({ country: 'XX' });
    const r = await decide(input, c, l);
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'rule', rule: 'rule:espiao:own', location: null, rcid: null });
    expect(r.obs.capCount).toBeNull();
    expect(l.peek(spinKey(r.origin, input.ts))).toBe(0);
    expect(l.peek(spinKey('clone', input.ts))).toBe(0);
  });

  it('own com score 100 nunca leva 429: vai para a página segura (ou COMPLETA safe_unavailable), rateLimitApplied false', async () => {
    const sem = await decide(own({ headers: BOT }), cfg(), new MemoryLedger());
    expect(sem.score).toBe(100);
    expect(sem).toMatchObject({ decision: 'COMPLETA', reason: 'safe_unavailable', policy: { action: 'rate_limit' }, rateLimitApplied: false });
    const com = await decide(own({ headers: BOT }), withRule('COMPLETA'), new MemoryLedger());
    expect(com).toMatchObject({ decision: 'REDUZIDA', reason: 'safe_score', rateLimitApplied: false });
  });

  it('REDUZIDA em own sem página segura: COMPLETA safe_unavailable', async () => {
    const r = await decide(own({ country: 'XX' }), withRule('REDUZIDA', { safePages: {} }), new MemoryLedger());
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'safe_unavailable', rule: 'rule:espiao:safe_unavailable' });
  });

  it('plataforma de anúncio vem ANTES: COMPLETA allowlist, mesmo com regra que casa em tudo; IA vai para a página segura', async () => {
    const c = cfg({ safePages: { [OWN]: PAGE }, rules: [rule('tudo', ANY_HOST, 'REDUZIDA')] });
    for (const ua of ['facebookexternalhit/1.1', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'Bytespider']) {
      const r = await decide(own({ headers: { 'user-agent': ua } }), c, new MemoryLedger());
      expect(r, ua).toMatchObject({ decision: 'COMPLETA', reason: 'allowlist' });
    }
    const ia = await decide(own({ headers: { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' } }), c, new MemoryLedger());
    expect(ia).toMatchObject({ decision: 'REDUZIDA', reason: 'ai_policy', location: PAGE });
  });

  it('clone: 1º hit de humano continua COMPLETA first_hit mesmo com regra que casa', async () => {
    const r = await decide(req({ country: 'XX' }), withRule('REDUZIDA'), new MemoryLedger());
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'first_hit' });
  });
});
