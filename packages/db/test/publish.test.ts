import { ConfigError, decide, makeRcid, MemoryLedger, parseConfig } from '@desvio/core';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  activateRule, activeSnapshot, addDomain, buildConfig, ConfigBuildError, createRule, dryRunRule, getSettings, getSnapshot, listAudit, listRules,
  pendingChanges, publishConfig, reorderRules, ruleDiscards, updateRule,
  resetBuckets, setDomainEnabled, updateAllocation, updateSettings, type Sql,
} from '../src';
import { ACTOR, makeDb, reqInput } from './helpers';

let q: Sql;
beforeEach(async () => {
  ({ q } = await makeDb());
});

async function ready(): Promise<void> {
  await addDomain(q, ACTOR, 'meusite.com.br');
  await updateSettings(q, ACTOR, { recoveryUrl: 'https://meusite.com.br/lp' });
}

describe('buildConfig', () => {
  it('sem domínio ativo ou sem recoveryUrl: erro, nunca config parcial', async () => {
    await expect(buildConfig(q)).rejects.toBeInstanceOf(ConfigBuildError);
    await addDomain(q, ACTOR, 'meusite.com.br');
    await expect(buildConfig(q)).rejects.toBeInstanceOf(ConfigBuildError);
  });

  it('só domínios ativos entram em ownHosts', async () => {
    await ready();
    await addDomain(q, ACTOR, 'outro.com');
    await setDomainEnabled(q, ACTOR, 'outro.com', false);
    expect((await buildConfig(q)).ownHosts).toEqual(['meusite.com.br']);
  });

  it('versão é hash do conteúdo: estável, e muda com qualquer configuração', async () => {
    await ready();
    const a = await buildConfig(q);
    expect((await buildConfig(q)).version).toBe(a.version);
    await updateAllocation(q, ACTOR, { globalPct: 10 });
    const b = await buildConfig(q);
    expect(b.version).not.toBe(a.version);
    await updateAllocation(q, ACTOR, { globalPct: 0 });
    expect((await buildConfig(q)).version).toBe(a.version);
  });

  it('IP IPv6 que chegue ao banco por fora da API estoura (defesa em profundidade)', async () => {
    await ready();
    await q.query(`insert into settings (key, value) values ('ownIps', '["::1/128"]'::jsonb)`);
    await expect(buildConfig(q)).rejects.toBeInstanceOf(ConfigError);
  });

  it('a config construída dirige o pipeline do core: 1º hit completa, 2º encaminha', async () => {
    await ready();
    await updateAllocation(q, ACTOR, { globalPct: 100 });
    const cfg = await buildConfig(q);
    const l = new MemoryLedger();
    const a = await decide(reqInput({ requestId: 'a', path: '/lp?utm_source=fb' }), cfg, l);
    const b = await decide(reqInput({ requestId: 'b', path: '/lp?utm_source=fb' }), cfg, l);
    expect(a.reason).toBe('first_hit');
    expect(b.decision).toBe('ENCAMINHAR');
    expect(b.location).toBe(`https://meusite.com.br/lp?utm_source=fb&dvr=1&rcid=${makeRcid(b.ts, 'b')}`);
    const own = await decide(reqInput({ host: 'www.meusite.com.br' }), cfg, l);
    expect(own.reason).toBe('own_host');
  });
});

describe('publishConfig', () => {
  it('um único ativo; republicar a mesma versão não faz nada nem audita', async () => {
    await ready();
    const p1 = await publishConfig(q, ACTOR);
    expect(p1.changed).toBe(true);
    const n = (await listAudit(q, { entity: 'config' })).length;
    const p2 = await publishConfig(q, ACTOR);
    expect(p2).toMatchObject({ changed: false });
    expect(await listAudit(q, { entity: 'config' })).toHaveLength(n);
    expect(await q.query('select 1 from config_snapshots where active')).toHaveLength(1);
  });

  it('nova versão desativa a anterior e o snapshot passa no parseConfig do edge', async () => {
    await ready();
    const v1 = (await publishConfig(q, ACTOR)).cfg.version;
    await updateAllocation(q, ACTOR, { globalPct: 25 });
    const v2 = (await publishConfig(q, ACTOR)).cfg.version;
    expect(v2).not.toBe(v1);
    expect(await q.query('select version from config_snapshots where active')).toEqual([{ version: v2 }]);
    expect(await q.query('select 1 from config_snapshots')).toHaveLength(2);
    const snap = await activeSnapshot(q);
    expect(parseConfig(snap)).toEqual(snap);
    expect(snap?.allocation.globalPct).toBe(25);
    const [last] = await listAudit(q, { entity: 'config' });
    expect(last).toMatchObject({ action: 'publish', before: { version: v1 }, after: { version: v2 } });
  });

  it('config inválida não publica nem audita', async () => {
    await expect(publishConfig(q, ACTOR)).rejects.toBeInstanceOf(ConfigBuildError);
    expect(await q.query('select 1 from config_snapshots')).toHaveLength(0);
    expect(await listAudit(q)).toHaveLength(0);
  });
});

describe('resetBuckets', () => {
  it('epoch + 1, audita como reset_buckets e muda a versão publicada', async () => {
    await ready();
    const v1 = (await publishConfig(q, ACTOR)).cfg.version;
    expect(await resetBuckets(q, ACTOR)).toBe(2);
    expect(await resetBuckets(q, ACTOR)).toBe(3);
    expect(((await getSettings(q))['allocation'] as { epoch: number }).epoch).toBe(3);
    const [last] = await listAudit(q, { entity: 'settings' });
    expect(last).toMatchObject({ action: 'reset_buckets' });
    expect(last?.diff).toEqual([{ path: 'allocation.epoch', op: 'change', before: 2, after: 3 }]);
    expect((await publishConfig(q, ACTOR)).cfg.version).not.toBe(v1);
  });
});

describe('pendingChanges e getSnapshot', () => {
  it('lista o que mudou desde a última publicação', async () => {
    await ready();
    const first = await pendingChanges(q);
    expect(first).toMatchObject({ pending: true, activeVersion: null, error: null });
    const v1 = (await publishConfig(q, ACTOR)).cfg.version;
    expect((await pendingChanges(q)).pending).toBe(false);
    await updateAllocation(q, ACTOR, { globalPct: 35 });
    const p = await pendingChanges(q);
    expect(p.pending).toBe(true);
    expect(p.diff).toEqual([{ path: 'allocation.globalPct', op: 'change', before: 0, after: 35 }]);
    expect(p.activeVersion).toBe(v1);
    expect((await getSnapshot(q, v1))?.version).toBe(v1);
    expect(await getSnapshot(q, 'inexistente')).toBeNull();
  });

  it('config que nem constrói vira erro explicado, sem lançar', async () => {
    const p = await pendingChanges(q);
    expect(p.pending).toBe(false);
    expect(p.error).toMatch(/domínio/);
  });
});

describe('regras no snapshot', () => {
  const cond = { field: 'host', op: 'contains', value: '.' };
  const activate = async (name: string, condition: unknown = cond, action: 'COMPLETA' | 'ENCAMINHAR' = 'ENCAMINHAR') => {
    const r = await createRule(q, ACTOR, { name, condition, action });
    await dryRunRule(q, ACTOR, r.id);
    await activateRule(q, ACTOR, r.id);
    return r;
  };

  it('só regras ATIVAS entram, na ordem das posições; rascunho e dry_run ficam fora', async () => {
    await ready();
    const b = await activate('b');
    const a = await activate('a');
    await createRule(q, ACTOR, { name: 'rascunho', condition: cond, action: 'COMPLETA' });
    const dry = await createRule(q, ACTOR, { name: 'so-dry', condition: cond, action: 'COMPLETA' });
    await dryRunRule(q, ACTOR, dry.id);
    expect((await buildConfig(q)).rules.map((r) => r.id)).toEqual([b.id, a.id]);
    await reorderRules(q, ACTOR, [a.id, b.id, dry.id, (await listRules(q)).find((r) => r.name === 'rascunho')!.id]);
    expect((await buildConfig(q)).rules.map((r) => r.id)).toEqual([a.id, b.id]);
  });

  it('ativar, editar e apagar regra mudam a versão e aparecem no diff de publicação', async () => {
    await ready();
    const v0 = (await buildConfig(q)).version;
    const r = await activate('x');
    const p = await pendingChanges(q);
    expect(p.pending).toBe(true);
    expect(p.nextVersion).not.toBe(v0);
    expect(p.diff.some((d) => d.path.startsWith('rules'))).toBe(true);
    await updateRule(q, ACTOR, r.id, { action: 'COMPLETA' }); // editar volta a rascunho: sai do snapshot
    expect((await buildConfig(q)).version).toBe(v0);
  });

  it('o snapshot publicado passa no parseConfig do edge com as regras e dirige o pipeline', async () => {
    await ready();
    await updateAllocation(q, ACTOR, { globalPct: 0 });
    const r = await activate('tudo');
    const { cfg } = await publishConfig(q, ACTOR);
    const edge = parseConfig(JSON.parse(JSON.stringify(cfg)));
    expect(edge?.rules.map((x) => x.id)).toEqual([r.id]);
    const l = new MemoryLedger();
    await decide(reqInput({ requestId: 'a' }), edge!, l);
    const b = await decide(reqInput({ requestId: 'b' }), edge!, l);
    expect(b).toMatchObject({ decision: 'ENCAMINHAR', reason: 'rule', rule: `rule:${r.id}` });
  });

  it('regra ativa inválida (ex.: campo de saída de antes do corte) BLOQUEIA a publicação no painel', async () => {
    await ready();
    const r = await activate('velha');
    await q.query(`update rules set condition = $2::jsonb where id = $1`, [r.id, JSON.stringify({ field: 'decision', op: 'eq', value: 'COMPLETA' })]);
    await expect(buildConfig(q)).rejects.toBeInstanceOf(ConfigBuildError);
    await expect(buildConfig(q)).rejects.toThrow(/regra ativa inválida.*campo desconhecido/);
    expect((await pendingChanges(q)).error).toMatch(/regra ativa inválida/);
  });

  it('criar regra com campo de saída ou origin é recusado', async () => {
    for (const f of ['decision', 'reason', 'rule', 'policy_action', 'action']) {
      await expect(createRule(q, ACTOR, { name: f, condition: { field: f, op: 'eq', value: 'x' }, action: 'COMPLETA' })).rejects.toThrow(/campo desconhecido/);
    }
  });

  it('dry-run avalia só campos de entrada sobre o log real', async () => {
    await ready();
    const r = await createRule(q, ACTOR, { name: 'dry', condition: { field: 'host', op: 'eq', value: 'clone.example' }, action: 'ENCAMINHAR' });
    const out = await dryRunRule(q, ACTOR, r.id);
    expect(out).toMatchObject({ matched: 0, total: 0 });
  });
});

describe('ruleDiscards: contador de regras descartadas na config ativa', () => {
  const cond = { field: 'host', op: 'contains', value: '.' };
  const mk = async (name: string) => {
    const r = await createRule(q, ACTOR, { name, condition: cond, action: 'COMPLETA' });
    await dryRunRule(q, ACTOR, r.id);
    await activateRule(q, ACTOR, r.id);
    return r;
  };

  it('sem publicação: versão nula e zeros', async () => {
    expect(await ruleDiscards(q)).toEqual({ version: null, total: 0, loaded: 0, discarded: [] });
  });

  it('snapshot são: todas carregadas, nenhuma descartada', async () => {
    await ready();
    await mk('a');
    await mk('b');
    const { cfg } = await publishConfig(q, ACTOR);
    expect(await ruleDiscards(q)).toEqual({ version: cfg.version, total: 2, loaded: 2, discarded: [] });
  });

  it('snapshot com regra que o parser atual recusa (campo removido da lista): conta e dá o motivo', async () => {
    await ready();
    const a = await mk('a');
    await mk('b');
    const { cfg } = await publishConfig(q, ACTOR);
    // simula parser mais novo: o corpo publicado ganha uma regra com campo que deixou de existir
    const body = { ...cfg, rules: [{ ...cfg.rules[0], condition: { field: 'asn_antigo', op: 'eq', value: 1 } }, cfg.rules[1]] };
    await q.query(`update config_snapshots set body = $2::jsonb where version = $1`, [cfg.version, JSON.stringify(body)]);
    const d = await ruleDiscards(q);
    expect(d).toMatchObject({ total: 2, loaded: 1 });
    expect(d.discarded).toHaveLength(1);
    expect(d.discarded[0]).toMatch(new RegExp(`${a.id}.*campo desconhecido: asn_antigo`));
  });

  it('remover campo da lista BLOQUEIA a publicação das regras que o usam (buildConfig estrito)', async () => {
    await ready();
    const r = await mk('usa-campo');
    await q.query(`update rules set condition = $2::jsonb where id = $1`, [r.id, JSON.stringify({ field: 'asn_antigo', op: 'eq', value: 1 })]);
    await expect(publishConfig(q, ACTOR)).rejects.toThrow(/regra ativa inválida/);
  });

  it('exists e missing passam por createRule; dry-run trata null como ausente e neq não casa ausente', async () => {
    await ready();
    const miss = await createRule(q, ACTOR, { name: 'sem-pais', condition: { field: 'country', op: 'missing' }, action: 'COMPLETA' });
    await expect(createRule(q, ACTOR, { name: 'x', condition: { field: 'country', op: 'exists', value: 'BR' }, action: 'COMPLETA' })).rejects.toThrow(/não leva valor/);
    const neq = await createRule(q, ACTOR, { name: 'nbr', condition: { field: 'country', op: 'neq', value: 'BR' }, action: 'COMPLETA' });
    await q.query(
      `insert into decision_log (ts, request_id, host, path, country, fp, score, decision, reason, rule, origin, action, status, policy_action, input_hash, config_version, input, record)
       values (now(), 'd1', 'clone.io', '/', null, 'fp', 10, 'COMPLETA', 'first_hit', 'r', 'clone', 'served', 200, 'allow', 'h', 'v', '{}', '{}'),
              (now(), 'd2', 'clone.io', '/', 'US', 'fp', 10, 'COMPLETA', 'first_hit', 'r', 'clone', 'served', 200, 'allow', 'h', 'v', '{}', '{}')`,
    );
    expect((await dryRunRule(q, ACTOR, miss.id)).matched).toBe(1); // só d1 (country null)
    expect((await dryRunRule(q, ACTOR, neq.id)).matched).toBe(1); // só d2: null não casa neq
  });
});

describe('fase 2: variante, alocação por origem e regra REDUZIDA no snapshot', () => {
  it('settings: variant e originPct são validados; valor ruim é recusado', async () => {
    await ready();
    await expect(updateSettings(q, ACTOR, { variant: { param: 'dv', value: 'r' } })).resolves.toEqual(['variant']);
    await expect(updateSettings(q, ACTOR, { variant: null })).resolves.toEqual(['variant']);
    for (const bad of [{ param: 'a b', value: 'r' }, { param: 'dv' }, 'dv=r', [], { param: 'dv', value: 'r&x' }]) {
      await expect(updateSettings(q, ACTOR, { variant: bad }), JSON.stringify(bad)).rejects.toThrow(/variant/);
    }
    const base = { paused: false, globalPct: 50, epoch: 1, hourlyCap: 10, ttlSec: 86400 };
    await expect(updateSettings(q, ACTOR, { allocation: { ...base, originPct: { meta: 20, google: 0 } } })).resolves.toEqual(['allocation']);
    for (const bad of [{ meta: 101 }, { meta: -1 }, { inventada: 5 }, { meta: 'x' }, []]) {
      await expect(updateSettings(q, ACTOR, { allocation: { ...base, originPct: bad } }), JSON.stringify(bad)).rejects.toThrow(/originPct/);
    }
  });

  it('o snapshot carrega variant, originPct e a regra REDUZIDA; o edge os lê e o pipeline obedece', async () => {
    await ready();
    await updateSettings(q, ACTOR, { variant: { param: 'dv', value: 'r' } });
    await updateAllocation(q, ACTOR, { globalPct: 100, originPct: { meta: 40 } });
    const r = await createRule(q, ACTOR, { name: 'oferta', condition: { field: 'path', op: 'contains', value: '/oferta' }, action: 'REDUZIDA' });
    await dryRunRule(q, ACTOR, r.id);
    await activateRule(q, ACTOR, r.id);
    const { cfg } = await publishConfig(q, ACTOR);
    const edge = parseConfig(JSON.parse(JSON.stringify(cfg)));
    expect(edge?.variant).toEqual({ param: 'dv', value: 'r' });
    expect(edge?.allocation.originPct).toEqual({ meta: 40 });
    expect(edge?.rules[0]).toMatchObject({ id: r.id, action: 'REDUZIDA' });
    const l = new MemoryLedger();
    await decide(reqInput({ requestId: 'a', path: '/oferta?fbclid=F' }), edge!, l);
    const b = await decide(reqInput({ requestId: 'b', path: '/oferta?fbclid=F' }), edge!, l);
    expect(b).toMatchObject({ decision: 'REDUZIDA', reason: 'rule', trafficOrigin: 'meta' });
  });

  it('dry-run da regra com campo origin usa a classificação do tráfego sobre o search do log', async () => {
    await ready();
    const rows: [string, string][] = [['d1', '?fbclid=1'], ['d2', '?gclid=1'], ['d3', '?utm_source=ig'], ['d4', '']];
    for (const [id, search] of rows) {
      await q.query(
        `insert into decision_log (ts, request_id, host, path, fp, score, decision, reason, rule, origin, action, status, policy_action, input_hash, config_version, input, record)
         values (now(), $1, 'clone.io', '/', 'fp'||$1, 10, 'COMPLETA', 'first_hit', 'r', 'clone', 'served', 200, 'allow', 'h', 'v', '{}', $2::jsonb)`,
        [id, JSON.stringify({ search })],
      );
    }
    const r = await createRule(q, ACTOR, { name: 'meta', condition: { field: 'origin', op: 'eq', value: 'meta' }, action: 'REDUZIDA' });
    expect(await dryRunRule(q, ACTOR, r.id)).toMatchObject({ matched: 2, total: 4 });
    await expect(createRule(q, ACTOR, { name: 'x', condition: { field: 'origin', op: 'eq', value: 'own' }, action: 'COMPLETA' })).rejects.toThrow(/origin: valores válidos/);
  });
});
