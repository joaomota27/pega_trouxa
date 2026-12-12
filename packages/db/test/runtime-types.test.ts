import { decide, MemoryLedger } from '@desvio/core';
import { expect, it } from 'vitest';
import {
  addDomain, buildConfig, cloneInventory, createRule, ingest, listAudit, listDecisions, listDomains, listRules,
  overviewByHour, recordDryRun, updateAllocation, updateSettings,
} from '../src';
import { ACTOR, makeDb, reqInput } from './helpers';

/**
 * Os tipos declarados valem em TEMPO DE EXECUÇÃO nos dois drivers. Este teste existe porque o
 * PGlite devolvia `bigint` como number e o `pg` como string, e as datas chegam como Date.
 */
it('tipos de runtime batem com as interfaces, em PGlite e em Postgres real', async () => {
  const { q } = await makeDb();
  await addDomain(q, ACTOR, 'meusite.com.br');
  await updateSettings(q, ACTOR, { recoveryUrl: 'https://meusite.com.br/lp' });
  await updateAllocation(q, ACTOR, { globalPct: 100 });
  const cfg = await buildConfig(q);
  const input = reqInput();
  const record = await decide(input, cfg, new MemoryLedger());
  await ingest(q, [
    { kind: 'decision', input, record, action: 'served', status: 200 },
    {
      kind: 'beacon', ts: input.ts, requestId: 'b1', fp: 'fp', country: null, asn: null, ok: true, reason: null,
      beacon: { v: 3, host: 'clone.io', b: 1, d: 1, r: 0, tz: 'UTC', sw: 390, atr: '', stale: false },
      consistent: true, configVersion: cfg.version,
    },
  ]);
  const rule = await createRule(q, ACTOR, { name: 'r', condition: { field: 'country', op: 'eq', value: 'BR' }, action: 'COMPLETA' });
  await recordDryRun(q, ACTOR, rule.id, 3);

  const d = (await listDecisions(q))[0]!;
  expect(d.ts).toBeInstanceOf(Date);
  expect([typeof d.score, typeof d.status, typeof d.asn]).toEqual(['number', 'number', 'number']);

  const h = (await overviewByHour(q, new Date(0), new Date(9e12)))[0]!;
  expect(h.hour).toBeInstanceOf(Date);
  expect([typeof h.requests, typeof h.visitors, typeof h.avg_score]).toEqual(['number', 'number', 'number']);

  const a = (await listAudit(q))[0]!;
  expect(typeof a.id).toBe('string');
  expect(a.ts).toBeInstanceOf(Date);
  expect(Array.isArray(a.diff)).toBe(true);

  const inv = (await cloneInventory(q))[0]!;
  expect(inv.first_seen).toBeInstanceOf(Date);
  expect(typeof inv.beacons).toBe('number');

  expect((await listDomains(q))[0]!.created_at).toBeInstanceOf(Date);
  expect((await listRules(q))[0]!.dry_run_at).toBeInstanceOf(Date);
});
