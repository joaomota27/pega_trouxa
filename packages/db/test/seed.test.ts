import { parseConfig } from '@desvio/core';
import { describe, expect, it } from 'vitest';
import { activeSnapshot, listAudit, listDomains, listRules, SEED_EMAIL, seedDev } from '../src';
import { makeDb } from './helpers';

describe('seed', () => {
  it('idempotente: duas execuções, mesmo estado, nenhuma auditoria nova', async () => {
    const { q } = await makeDb();
    const a = await seedDev(q);
    const audits = (await listAudit(q)).length;
    const b = await seedDev(q);
    expect(b.version).toBe(a.version);
    expect(b.actor.id).toBe(a.actor.id);
    expect(await listAudit(q)).toHaveLength(audits);
    expect(await listDomains(q)).toHaveLength(1);
    expect(await listRules(q)).toHaveLength(1);
    expect(await q.query('select 1 from users')).toHaveLength(1);
  });

  it('publica config válida; autor de sistema é um usuário desabilitado, sem login', async () => {
    const { q } = await makeDb();
    const { version } = await seedDev(q);
    const snap = await activeSnapshot(q);
    expect(snap?.version).toBe(version);
    expect(parseConfig(snap)).toEqual(snap);
    const [u] = await q.query<{ disabled: boolean; password_hash: string; email: string }>('select disabled, password_hash, email from users');
    expect(u).toMatchObject({ disabled: true, email: SEED_EMAIL, password_hash: '!disabled' });
    expect((await listAudit(q)).every((r) => r.actor_label === SEED_EMAIL)).toBe(true);
  });
});
