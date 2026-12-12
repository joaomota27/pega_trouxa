import { beforeEach, describe, expect, it } from 'vitest';
import {
  activateRule, addDomain, createRule, deleteRule, dryRunRule, DomainError, getSettings, listAudit, listDomains, listRules,
  recordDryRun, removeDomain, reorderRules, RuleError, setDomainEnabled, setRetentionDays, SettingError,
  updateAllocation, updateRule, updateSettings, type Sql,
} from '../src';
import { ACTOR, makeDb } from './helpers';

let q: Sql;
beforeEach(async () => {
  ({ q } = await makeDb());
});

describe('settings + auditoria', () => {
  it('grava autor e diff, só das chaves que mudaram', async () => {
    await updateSettings(q, ACTOR, { aiPolicy: 'block', rateLimitPerMin: 30 });
    const changed = await updateSettings(q, ACTOR, { aiPolicy: 'rate_limit', rateLimitPerMin: 30 });
    expect(changed).toEqual(['aiPolicy']);
    const [last] = await listAudit(q, { entity: 'settings' });
    expect(last).toMatchObject({ actor_label: ACTOR.label, action: 'update', before: { aiPolicy: 'block' }, after: { aiPolicy: 'rate_limit' } });
    expect(last?.diff).toEqual([{ path: 'aiPolicy', op: 'change', before: 'block', after: 'rate_limit' }]);
  });

  it('valor igual ao atual não escreve nem audita', async () => {
    await updateSettings(q, ACTOR, { rateLimitAt: 70 });
    const n = (await listAudit(q)).length;
    expect(await updateSettings(q, ACTOR, { rateLimitAt: 70 })).toEqual([]);
    expect(await listAudit(q)).toHaveLength(n);
  });

  it('snippetPct não existe mais: o PCT do snippet é allocation.globalPct', async () => {
    await expect(updateSettings(q, ACTOR, { snippetPct: 10 } as never)).rejects.toBeInstanceOf(SettingError);
  });

  it('valida: IPv6, faixa, desconhecida, http, peso inválido', async () => {
    const bad: Array<Record<string, unknown>> = [
      { ownIps: ['::1/128'] }, { clientIps: ['10.0.0.0/33'] }, { snippetPct: 50 }, { aiPolicy: 'xx' },
      { recoveryUrl: 'http://rec.example/' }, { weights: { inventado: 5 } }, { weights: { webdriver: 500 } },
      { allocation: { paused: false, globalPct: 150, epoch: 1, hourlyCap: 1, ttlSec: 86400 } },
      { naoExiste: 1 },
    ];
    for (const patch of bad) {
      await expect(updateSettings(q, ACTOR, patch as never), JSON.stringify(patch)).rejects.toBeInstanceOf(SettingError);
    }
  });

  it('um valor inválido no lote: nada é gravado', async () => {
    await expect(updateSettings(q, ACTOR, { aiPolicy: 'block', rateLimitAt: 999 })).rejects.toBeInstanceOf(SettingError);
    expect(await getSettings(q)).toEqual({});
    expect(await listAudit(q)).toHaveLength(0);
  });

  it('alteração e auditoria na mesma transação: falha depois desfaz as duas', async () => {
    await expect(
      q.tx(async (t) => {
        await updateSettings(t, ACTOR, { aiPolicy: 'allow' });
        throw new Error('falha depois');
      }),
    ).rejects.toThrow('falha depois');
    expect(await getSettings(q)).toEqual({});
    expect(await listAudit(q)).toHaveLength(0);
  });

  it('updateAllocation preserva o resto e o diff desce até o campo', async () => {
    await updateAllocation(q, ACTOR, { globalPct: 20 });
    await updateAllocation(q, ACTOR, { globalPct: 40 });
    expect((await getSettings(q))['allocation']).toEqual({ paused: false, globalPct: 40, epoch: 1, hourlyCap: 1000, ttlSec: 86400 });
    const [last] = await listAudit(q);
    expect(last?.diff).toEqual([{ path: 'allocation.globalPct', op: 'change', before: 20, after: 40 }]);
  });

  it('retenção: altera, audita e valida', async () => {
    await setRetentionDays(q, ACTOR, 7);
    expect(await q.query('select log_days from retention')).toEqual([{ log_days: 7 }]);
    expect((await listAudit(q, { entity: 'retention' }))[0]?.diff).toEqual([
      { path: 'logRetentionDays', op: 'change', before: 30, after: 7 },
    ]);
    await expect(setRetentionDays(q, ACTOR, 0)).rejects.toBeInstanceOf(SettingError);
  });
});

describe('domínios', () => {
  it('normaliza URL, www, porta e caixa; audita; recusa duplicado e lixo', async () => {
    const d = await addDomain(q, ACTOR, 'https://WWW.MeuSite.com.br:443/path?x=1');
    expect(d.host).toBe('meusite.com.br');
    await expect(addDomain(q, ACTOR, 'meusite.com.br')).rejects.toMatchObject({ code: 'exists' });
    for (const bad of ['', 'not a host', 'localhost', 'a..com', '-a.com']) {
      await expect(addDomain(q, ACTOR, bad), bad).rejects.toBeInstanceOf(DomainError);
    }
    expect((await listAudit(q, { entity: 'domain' }))[0]).toMatchObject({ action: 'create', entity_id: 'meusite.com.br' });
  });

  it('desativar e remover auditam; desativar de novo não repete', async () => {
    await addDomain(q, ACTOR, 'a.com');
    await setDomainEnabled(q, ACTOR, 'a.com', false);
    await setDomainEnabled(q, ACTOR, 'a.com', false);
    expect((await listDomains(q))[0]?.enabled).toBe(false);
    await removeDomain(q, ACTOR, 'a.com');
    expect(await listDomains(q)).toHaveLength(0);
    expect((await listAudit(q, { entity: 'domain' })).map((r) => r.action)).toEqual(['delete', 'update', 'create']);
    await expect(removeDomain(q, ACTOR, 'a.com')).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('regras', () => {
  it('ativar exige dry-run; editar condição invalida o dry-run', async () => {
    const r = await createRule(q, ACTOR, { name: 'r1', condition: { field: 'country', op: 'eq', value: 'BR' }, action: 'COMPLETA' });
    await expect(activateRule(q, ACTOR, r.id)).rejects.toMatchObject({ code: 'dry_run_required' });
    await recordDryRun(q, ACTOR, r.id, 12);
    await activateRule(q, ACTOR, r.id);
    expect((await listRules(q))[0]).toMatchObject({ status: 'active', dry_run_matched: 12 });
    await updateRule(q, ACTOR, r.id, { condition: { field: 'country', op: 'eq', value: 'US' } });
    expect((await listRules(q))[0]).toMatchObject({ status: 'draft', dry_run_at: null });
    await expect(activateRule(q, ACTOR, r.id)).rejects.toBeInstanceOf(RuleError);
  });

  it('reordena trocando posições; lista incompleta é recusada', async () => {
    const a = await createRule(q, ACTOR, { name: 'a', condition: { field: 'country', op: 'eq', value: 'BR' }, action: 'COMPLETA' });
    const b = await createRule(q, ACTOR, { name: 'b', condition: { field: 'country', op: 'eq', value: 'BR' }, action: 'ENCAMINHAR' });
    const c = await createRule(q, ACTOR, { name: 'c', condition: { field: 'country', op: 'eq', value: 'BR' }, action: 'COMPLETA' });
    await reorderRules(q, ACTOR, [c.id, a.id, b.id]);
    expect((await listRules(q)).map((r) => r.name)).toEqual(['c', 'a', 'b']);
    await expect(reorderRules(q, ACTOR, [a.id, b.id])).rejects.toMatchObject({ code: 'bad_order' });
    await expect(reorderRules(q, ACTOR, [a.id, a.id, b.id])).rejects.toMatchObject({ code: 'bad_order' });
  });
});

describe('excluir regra', () => {
  it('apaga, fecha o vão de posições e audita o conteúdo removido', async () => {
    const c = { field: 'country', op: 'eq', value: 'BR' } as const;
    const a = await createRule(q, ACTOR, { name: 'a', condition: c, action: 'COMPLETA' });
    const b = await createRule(q, ACTOR, { name: 'b', condition: c, action: 'COMPLETA' });
    const d = await createRule(q, ACTOR, { name: 'd', condition: c, action: 'COMPLETA' });
    await deleteRule(q, ACTOR, b.id);
    expect((await listRules(q)).map((r) => [r.name, r.position])).toEqual([['a', 1], ['d', 2]]);
    const [last] = await listAudit(q, { entity: 'rule' });
    expect(last).toMatchObject({ action: 'delete', entity_id: b.id, after: null });
    await expect(deleteRule(q, ACTOR, b.id)).rejects.toMatchObject({ code: 'not_found' });
    void a; void d;
  });
});

describe('domínio safe e página segura', () => {
  it('tipo safe: nunca em ownHosts, sem sobreposição, e a página segura só aponta para host safe', async () => {
    const { addDomain, setDomainSafeUrl, buildConfig, updateSettings } = await import('../src');
    await addDomain(q, ACTOR, 'meusite.com.br');
    await updateSettings(q, ACTOR, { recoveryUrl: 'https://meusite.com.br/lp' });
    // host safe não pode ser (nem conter, nem estar sob) um site próprio
    await expect(addDomain(q, ACTOR, 'loja.meusite.com.br', undefined, 'safe')).rejects.toMatchObject({ code: 'overlap' });
    await expect(addDomain(q, ACTOR, 'meusite.com.br', undefined, 'safe')).rejects.toMatchObject({ code: 'exists' });
    // sem domínio safe cadastrado, a URL é recusada
    await expect(setDomainSafeUrl(q, ACTOR, 'meusite.com.br', 'https://seguro.example/p')).rejects.toMatchObject({ code: 'bad_safe_url' });
    await addDomain(q, ACTOR, 'seguro.example', 'página segura', 'safe');
    await expect(addDomain(q, ACTOR, 'meusite.com.br.seguro.example', undefined, 'own')).rejects.toMatchObject({ code: 'overlap' });
    await expect(setDomainSafeUrl(q, ACTOR, 'meusite.com.br', 'http://seguro.example/p')).rejects.toMatchObject({ code: 'bad_safe_url' });
    await expect(setDomainSafeUrl(q, ACTOR, 'meusite.com.br', 'https://outro.example/p')).rejects.toMatchObject({ code: 'bad_safe_url' });
    await expect(setDomainSafeUrl(q, ACTOR, 'seguro.example', 'https://seguro.example/p')).rejects.toMatchObject({ code: 'bad_safe_url' });
    await expect(setDomainSafeUrl(q, ACTOR, 'nao.existe.com', 'https://seguro.example/p')).rejects.toMatchObject({ code: 'not_found' });
    await setDomainSafeUrl(q, ACTOR, 'meusite.com.br', 'https://seguro.example/oferta');
    const doms = await listDomains(q);
    expect(doms.find((d) => d.host === 'meusite.com.br')).toMatchObject({ kind: 'own', safe_url: 'https://seguro.example/oferta' });
    expect(doms.find((d) => d.host === 'seguro.example')).toMatchObject({ kind: 'safe', safe_url: null });
    const cfg = await buildConfig(q);
    expect(cfg.ownHosts).toEqual(['meusite.com.br']);
    expect(cfg.safeHosts).toEqual(['seguro.example']);
    expect(cfg.safePages).toEqual({ 'meusite.com.br': 'https://seguro.example/oferta' });
    // o banco também recusa: domínio safe com safe_url, e kind inválido
    await expect(q.query(`update domains set safe_url = 'https://x.example' where host = 'seguro.example'`)).rejects.toThrow();
    await expect(q.query(`update domains set kind = 'outro' where host = 'seguro.example'`)).rejects.toThrow();
  });

  it('desligar o domínio safe que uma página segura usa bloqueia o publish (ConfigError); limpar a página libera', async () => {
    const { addDomain, setDomainSafeUrl, setDomainEnabled, buildConfig, updateSettings } = await import('../src');
    await addDomain(q, ACTOR, 'meusite.com.br');
    await addDomain(q, ACTOR, 'seguro.example', undefined, 'safe');
    await updateSettings(q, ACTOR, { recoveryUrl: 'https://meusite.com.br/lp' });
    await setDomainSafeUrl(q, ACTOR, 'meusite.com.br', 'https://seguro.example/p');
    await setDomainEnabled(q, ACTOR, 'seguro.example', false);
    await expect(buildConfig(q)).rejects.toThrow(/não é um domínio do tipo safe/);
    await setDomainSafeUrl(q, ACTOR, 'meusite.com.br', null);
    expect((await buildConfig(q)).safePages).toEqual({});
  });
});

describe('dry-run real', () => {
  it('conta casamentos no decision_log recente e libera a ativação', async () => {
    const mk = (id: string, country: string, score: number) =>
      q.query(
        `insert into decision_log (ts, request_id, host, path, country, fp, score, decision, reason, rule, origin, action, status,
           policy_action, input_hash, config_version, input, record)
         values (now(), $1, 'clone.io', '/', $2, 'fp', $3, 'COMPLETA', 'first_hit', 'r', 'clone', 'served', 200, 'allow', 'h', 'v', '{}', '{}')`,
        [id, country, score],
      );
    await mk('1', 'BR', 90);
    await mk('2', 'BR', 10);
    await mk('3', 'US', 95);
    const r = await createRule(q, ACTOR, {
      name: 'br-alto',
      condition: { all: [{ field: 'country', op: 'eq', value: 'BR' }, { field: 'score', op: 'gte', value: 70 }] },
      action: 'ENCAMINHAR',
    });
    await expect(activateRule(q, ACTOR, r.id)).rejects.toMatchObject({ code: 'dry_run_required' });
    expect(await dryRunRule(q, ACTOR, r.id)).toEqual({ matched: 1, total: 3, windowHours: 24 });
    await activateRule(q, ACTOR, r.id);
    expect((await listRules(q))[0]).toMatchObject({ status: 'active', dry_run_matched: 1 });
  });

  it('dry-run por aparelho: lê o User-Agent guardado no input', async () => {
    const mk = (id: string, headers: Record<string, string>) =>
      q.query(
        `insert into decision_log (ts, request_id, host, path, fp, score, decision, reason, rule, origin, action, status,
           policy_action, input_hash, config_version, input, record)
         values (now(), $1, 'clone.io', '/', 'fp', 0, 'COMPLETA', 'first_hit', 'r', 'clone', 'served', 200, 'allow', 'h', 'v', $2::jsonb, '{}')`,
        [id, JSON.stringify({ headers })],
      );
    await mk('d1', { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 Safari/604.1' });
    await mk('d2', { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15' });
    await mk('d3', {});
    const r = await createRule(q, ACTOR, { name: 'cel', condition: { field: 'device', op: 'eq', value: 'mobile' }, action: 'ENCAMINHAR' });
    expect(await dryRunRule(q, ACTOR, r.id)).toEqual({ matched: 1, total: 3, windowHours: 24 });
  });

  it('REDIRECIONAR: guarda o destino, publica no snapshot e recusa destino ruim', async () => {
    const cond = { field: 'origin', op: 'eq', value: 'meta' };
    await expect(createRule(q, ACTOR, { name: 'sem', condition: cond, action: 'REDIRECIONAR' })).rejects.toMatchObject({ code: 'bad_target' });
    await expect(createRule(q, ACTOR, { name: 'http', condition: cond, action: 'REDIRECIONAR', target: 'http://x.com' })).rejects.toMatchObject({ code: 'bad_target' });
    const r = await createRule(q, ACTOR, { name: 'meta', condition: cond, action: 'REDIRECIONAR', target: 'https://dest.example/p' });
    expect(r.target).toBe('https://dest.example/p');
    // destino em ação que não é REDIRECIONAR é ignorado (nunca fica gravado)
    const c = await createRule(q, ACTOR, { name: 'c', condition: cond, action: 'COMPLETA', target: 'https://lixo.example' });
    expect(c.target).toBeNull();
    // o banco recusa a combinação inválida mesmo sem passar pelo código
    await expect(q.query(`update rules set target = null where id = $1`, [r.id])).rejects.toThrow();
  });

  it('escopo: grava, recusa inválido, o banco também, e o dry-run só conta dentro do caminho', async () => {
    const cond = { field: 'host', op: 'contains', value: '.' };
    await expect(createRule(q, ACTOR, { name: 'x', condition: cond, action: 'COMPLETA', scope: 'oferta' })).rejects.toMatchObject({ code: 'bad_scope' });
    await expect(createRule(q, ACTOR, { name: 'x', condition: cond, action: 'COMPLETA', scope: '/a?b=1' })).rejects.toMatchObject({ code: 'bad_scope' });
    const vazio = await createRule(q, ACTOR, { name: 'inteiro', condition: cond, action: 'COMPLETA', scope: '  ' });
    expect(vazio.scope).toBeNull();
    const r = await createRule(q, ACTOR, { name: 'oferta', condition: cond, action: 'COMPLETA', scope: '/oferta' });
    expect(r.scope).toBe('/oferta');
    await expect(q.query(`update rules set scope = 'sem-barra' where id = $1`, [r.id])).rejects.toThrow();
    const mk = (id: string, path: string) =>
      q.query(
        `insert into decision_log (ts, request_id, host, path, fp, score, decision, reason, rule, origin, action, status,
           policy_action, input_hash, config_version, input, record)
         values (now(), $1, 'clone.io', $2, 'fp', 0, 'COMPLETA', 'first_hit', 'r', 'clone', 'served', 200, 'allow', 'h', 'v', '{}', '{}')`,
        [id, path],
      );
    await mk('s1', '/oferta');
    await mk('s2', '/oferta/x');
    await mk('s3', '/obrigado');
    expect(await dryRunRule(q, ACTOR, r.id)).toEqual({ matched: 2, total: 3, windowHours: 24 });
    expect(await dryRunRule(q, ACTOR, vazio.id)).toEqual({ matched: 3, total: 3, windowHours: 24 });
  });

  it('condição inválida nem entra no banco', async () => {
    await expect(createRule(q, ACTOR, { name: 'x', condition: { field: 'ip', op: 'eq', value: 1 }, action: 'COMPLETA' })).rejects.toThrow();
    expect(await listRules(q)).toHaveLength(0);
  });
});
