import { decide, makeRcid, MemoryLedger, parseBeacon, replay, type DesvioConfig, type EdgeLogRow, type RequestInput } from '@desvio/core';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  addDomain, beaconTotals, buildConfig, byRcid, ledgerHealth, recoveredTotals, overviewTotals, cloneInventory, getReplayRow, ingest, listDecisions, overviewByHour,
  purgeLogs, setRetentionDays, updateAllocation, updateSettings, type Sql,
} from '../src';
import { ACTOR, makeDb, reqInput } from './helpers';

let q: Sql;
let cfg: DesvioConfig;
beforeEach(async () => {
  ({ q } = await makeDb());
  await addDomain(q, ACTOR, 'meusite.com.br');
  await updateSettings(q, ACTOR, { recoveryUrl: 'https://meusite.com.br/lp' });
  await updateAllocation(q, ACTOR, { globalPct: 100 });
  cfg = await buildConfig(q);
});

const T0 = Date.UTC(2026, 11, 6, 12, 0, 0);
const DIRTY = '/lp?utm_source=fb&utm_campaign=c1&email=a%40b.com&fbclid=F&evil=%3Cx%3E';

/** Roda o pipeline real e monta a linha que o edge mandaria para a fila. */
async function edgeRows(inputs: RequestInput[]): Promise<EdgeLogRow[]> {
  const l = new MemoryLedger();
  const rows: EdgeLogRow[] = [];
  for (const input of inputs) {
    const record = await decide(input, cfg, l);
    const blocked = record.policy.action === 'block';
    const redirected = !blocked && record.decision === 'ENCAMINHAR';
    rows.push({
      kind: 'decision', input, record,
      action: blocked ? 'blocked' : redirected ? 'redirected' : 'served',
      status: blocked ? 403 : redirected ? 302 : 200,
    });
  }
  return rows;
}

function beaconRow(over: { id: string; body: Record<string, unknown>; ts?: number; ok?: boolean }): EdgeLogRow {
  const p = parseBeacon(JSON.stringify(over.body), { minVersion: 2, currentVersion: 3, ownHosts: ['meusite.com.br'] });
  return {
    kind: 'beacon', ts: over.ts ?? T0, requestId: over.id, fp: 'fpB', country: 'BR', asn: 64500,
    ok: p.ok, reason: p.ok ? null : p.reason, beacon: p.ok ? p.beacon : null,
    consistent: p.ok ? true : null, configVersion: cfg.version,
  };
}
const B3 = { v: 3, host: 'clone.io', b: 31, d: 1, r: 1, tz: 'UTC', sw: 390, rc: 'rc_lx3k9z1a2b', atr: 'utm_source=fb&rcid=rc_lx3k9z1a2b' };

describe('ingest de decisões', () => {
  it('grava rcid e location só no ENCAMINHAR; attribution é jsonb com as cinco chaves', async () => {
    const rows = await edgeRows([reqInput({ requestId: 'a', path: DIRTY }), reqInput({ requestId: 'b', ts: T0 + 1000, path: DIRTY })]);
    expect(await ingest(q, rows)).toEqual({ decisions: 2, beacons: 0, clicks: 0 });
    const out = await q.query<{ request_id: string; rcid: string | null; location: string | null; decision: string }>(
      'select request_id, rcid, location, decision from decision_log order by ts',
    );
    expect(out[0]).toMatchObject({ request_id: 'a', rcid: null, location: null, decision: 'COMPLETA' });
    expect(out[1]).toMatchObject({ request_id: 'b', rcid: makeRcid(T0 + 1000, 'b'), decision: 'ENCAMINHAR' });
    expect(out[1]?.location).toBe(`https://meusite.com.br/lp?utm_source=fb&utm_campaign=c1&fbclid=F&dvr=1&rcid=${makeRcid(T0 + 1000, 'b')}`);
    const attr = await q.query<{ a: Record<string, string> }>(`select attribution as a from decision_log where request_id = 'b'`);
    expect(attr[0]?.a).toEqual({ utm_source: 'fb', utm_campaign: 'c1', fbclid: 'F' });
  });

  it('reentrega da fila não duplica', async () => {
    const rows = await edgeRows([reqInput({ requestId: 'a' }), reqInput({ requestId: 'b', ts: T0 + 1000 })]);
    expect(await ingest(q, rows)).toEqual({ decisions: 2, beacons: 0, clicks: 0 });
    expect(await ingest(q, rows)).toEqual({ decisions: 0, beacons: 0, clicks: 0 });
    expect(await q.query('select 1 from decision_log')).toHaveLength(2);
  });

  it('o replay do core reproduz a decisão lida do banco', async () => {
    await ingest(q, await edgeRows([reqInput({ requestId: 'a', path: DIRTY }), reqInput({ requestId: 'b', ts: T0 + 1000, path: DIRTY })]));
    for (const id of ['a', 'b']) {
      const row = await getReplayRow(q, id);
      expect(row).not.toBeNull();
      const res = await replay(row!, cfg);
      expect(res.diff).toEqual([]);
    }
    expect(await getReplayRow(q, 'inexistente')).toBeNull();
  });

  it('adulterar o input no banco quebra o replay (inputHash)', async () => {
    await ingest(q, await edgeRows([reqInput({ requestId: 'a' })]));
    await q.query(`update decision_log set input = jsonb_set(input, '{ip}', '"198.51.100.9"')`);
    const res = await replay((await getReplayRow(q, 'a'))!, cfg);
    expect(res.ok).toBe(false);
    expect(res.diff[0]).toMatch(/^inputHash/);
  });

  it('a query crua fica só em input/record (replay), nunca em coluna consultável', async () => {
    await ingest(q, await edgeRows([reqInput({ requestId: 'a', path: DIRTY })]));
    const [r] = await q.query<{ path: string; raw: string; attr_email: boolean }>(
      `select path, input->>'path' as raw, (attribution ? 'email') as attr_email from decision_log`,
    );
    expect(r?.path).toBe('/lp');
    expect(r?.raw).toBe(DIRTY);
    expect(r?.attr_email).toBe(false);
  });
});

describe('ingest de beacons', () => {
  it('aceito v3: rc e atr jsonb; v2 stale: sem rc e atr cru descartado; revogado: motivo, sem host', async () => {
    const rows = [
      beaconRow({ id: 'b3', body: B3 }),
      beaconRow({ id: 'b2', ts: T0 + 1, body: { ...B3, v: 2, rc: 'rc_forjado1', atr: '?utm_source=fb&email=a%40b.com&cpf=123' } }),
      beaconRow({ id: 'b1', ts: T0 + 2, body: { ...B3, v: 1 } }),
    ];
    expect(await ingest(q, rows)).toEqual({ decisions: 0, beacons: 3, clicks: 0 });
    const out = await q.query<{ request_id: string; ok: boolean; stale: boolean; host: string | null; rc: string | null; atr: Record<string, string>; reason: string | null; v: number | null }>(
      'select request_id, ok, stale, host, rc, atr, reason, v from beacon_log order by ts',
    );
    expect(out[0]).toMatchObject({ request_id: 'b3', ok: true, stale: false, host: 'clone.io', rc: 'rc_lx3k9z1a2b', atr: { utm_source: 'fb' }, v: 3 });
    expect(out[1]).toMatchObject({ request_id: 'b2', ok: true, stale: true, rc: null, atr: { utm_source: 'fb' }, v: 2 });
    expect(out[2]).toMatchObject({ request_id: 'b1', ok: false, host: null, reason: 'revoked', v: null, atr: {} });
    expect(JSON.stringify(out[1]?.atr)).not.toMatch(/email|cpf/);
  });

  it('reentrega do beacon não duplica', async () => {
    const rows = [beaconRow({ id: 'b3', body: B3 })];
    await ingest(q, rows);
    expect(await ingest(q, rows)).toEqual({ decisions: 0, beacons: 0, clicks: 0 });
  });
});

describe('consultas do painel', () => {
  beforeEach(async () => {
    const inputs = [
      reqInput({ requestId: 'a', path: DIRTY }),
      reqInput({ requestId: 'bbbb', ts: T0 + 1000, path: DIRTY }),
      reqInput({ requestId: 'c', ts: T0 + 3_600_000, host: 'meusite.com.br', ip: '198.51.100.5' }),
      reqInput({ requestId: 'd', ts: T0 + 3_600_001, headers: { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' } }),
    ];
    await ingest(q, await edgeRows(inputs));
  });

  it('overviewByHour agrega por hora', async () => {
    const h = await overviewByHour(q, new Date(T0 - 1000), new Date(T0 + 7_200_000));
    expect(h).toHaveLength(2);
    expect(h[0]).toMatchObject({ requests: 2, visitors: 1, redirected: 1, served: 1, clone: 2 });
    expect(h[1]).toMatchObject({ requests: 2, blocked: 1, served: 1 });
  });

  it('overviewTotals: visitantes distintos na janela inteira, não a soma das horas', async () => {
    const t = await overviewTotals(q, new Date(T0 - 1000), new Date(T0 + 7_200_000));
    expect(t).toMatchObject({ requests: 4, redirected: 1, blocked: 1, served: 2, clone: 3 });
    expect(t.visitors).toBeLessThan(4);
    expect(await overviewTotals(q, new Date(0), new Date(1))).toMatchObject({ requests: 0, visitors: 0, avg_score: 0 });
  });

  it('beaconTotals separa aceitos, stale e rejeitados', async () => {
    await ingest(q, [
      beaconRow({ id: 't1', body: B3 }),
      beaconRow({ id: 't2', ts: T0 + 1, body: { ...B3, v: 2 } }),
      beaconRow({ id: 't3', ts: T0 + 2, body: { ...B3, v: 0 } }),
    ]);
    expect(await beaconTotals(q, new Date(T0 - 1000), new Date(T0 + 1000))).toEqual({ beacons: 2, stale: 1, rejected: 1, hosts: 1 });
  });

  it('listDecisions filtra e ordena do mais novo', async () => {
    expect((await listDecisions(q)).map((r) => r.request_id)).toEqual(['d', 'c', 'bbbb', 'a']);
    expect((await listDecisions(q, { action: 'redirected' })).map((r) => r.request_id)).toEqual(['bbbb']);
    expect((await listDecisions(q, { host: 'meusite.com.br' })).map((r) => r.request_id)).toEqual(['c']);
    expect((await listDecisions(q, { limit: 1 })).map((r) => r.request_id)).toEqual(['d']);
    expect((await listDecisions(q, { rcid: makeRcid(T0 + 1000, 'bbbb') })).map((r) => r.request_id)).toEqual(['bbbb']);
    expect((await listDecisions(q, { decision: 'ENCAMINHAR' })).every((r) => r.rcid !== null)).toBe(true);
  });

  it('byRcid junta decisão e beacon que carregam o mesmo id', async () => {
    await ingest(q, [beaconRow({ id: 'bx', body: { ...B3, rc: makeRcid(T0 + 1000, 'bbbb') } })]);
    const j = await byRcid(q, makeRcid(T0 + 1000, 'bbbb'));
    expect(j.decisions.map((r) => r.request_id)).toEqual(['bbbb']);
    expect(j.beacons).toHaveLength(1);
    expect(await byRcid(q, 'rc_nada')).toEqual({ decisions: [], beacons: [] });
  });

  it('inventário de clones: só beacons aceitos, por host', async () => {
    await ingest(q, [
      beaconRow({ id: 'x1', body: B3 }),
      beaconRow({ id: 'x2', ts: T0 + 5, body: { ...B3, v: 2 } }),
      beaconRow({ id: 'x3', ts: T0 + 6, body: { ...B3, host: 'outro.io' } }),
      beaconRow({ id: 'x4', ts: T0 + 7, body: { ...B3, v: 0 } }),
    ]);
    const inv = await cloneInventory(q);
    expect(inv.map((r) => [r.host, r.beacons, r.stale_beacons])).toEqual([['clone.io', 2, 1], ['outro.io', 1, 0]]);
  });
});

describe('retenção', () => {
  it('purgeLogs respeita os dias configurados', async () => {
    const old = Date.now() - 40 * 86_400_000;
    await ingest(q, await edgeRows([reqInput({ requestId: 'old', ts: old }), reqInput({ requestId: 'new', ts: Date.now(), ip: '198.51.100.8' })]));
    await ingest(q, [beaconRow({ id: 'ob', ts: old, body: B3 }), beaconRow({ id: 'nb', ts: Date.now(), body: B3 })]);
    expect(await purgeLogs(q)).toEqual({ decisions: 1, beacons: 1 }); // padrão 30 dias
    await setRetentionDays(q, ACTOR, 1);
    expect(await purgeLogs(q)).toEqual({ decisions: 0, beacons: 0 });
    expect(await q.query('select 1 from decision_log')).toHaveLength(1);
  });
});

describe('join por rcid: a MESMA string nas duas tabelas', () => {
  it('beacon do snippet (rc) e chegada no host de recuperação (rcid adotado) se encontram em byRcid', async () => {
    const rc = 'rc_lx3k9z1a2b'; // gerado pelo snippet; vai no beacon E na query do redirect
    const arrival = reqInput({ requestId: 'chegada', ts: T0 + 5000, host: 'meusite.com.br', path: `/lp?utm_source=fb&rcid=${rc}` });
    const rows = [
      beaconRow({ id: 'bx', ts: T0 + 4000, body: { ...B3, rc, atr: `utm_source=fb&rcid=${rc}` } }),
      ...(await edgeRows([arrival])),
    ];
    await ingest(q, rows);
    const [d] = await q.query<{ rcid: string; decision: string; location: string | null }>(
      `select rcid, decision, location from decision_log where request_id = 'chegada'`,
    );
    const [b] = await q.query<{ rc: string }>(`select rc from beacon_log where request_id = 'bx'`);
    expect(d).toMatchObject({ rcid: rc, decision: 'COMPLETA', location: null });
    expect(b?.rc).toBe(d?.rcid); // mesma string, byte a byte
    const j = await byRcid(q, rc);
    expect(j.decisions.map((r) => r.request_id)).toEqual(['chegada']);
    expect(j.beacons).toHaveLength(1);
  });

  it('o rcid do ENCAMINHAR do edge também junta com a chegada do 302 (mesma string)', async () => {
    const l = new MemoryLedger();
    const first = reqInput({ requestId: 'e1', ts: T0 });
    const second = reqInput({ requestId: 'e2', ts: T0 + 1000 });
    const rec1 = await decide(first, cfg, l);
    const rec2 = await decide(second, cfg, l);
    expect(rec1.rcid).toBeNull();
    expect(rec2.decision).toBe('ENCAMINHAR');
    const arrival = reqInput({ requestId: 'e3', ts: T0 + 2000, host: 'meusite.com.br', path: new URL(rec2.location!).pathname + new URL(rec2.location!).search });
    await ingest(q, await edgeRows([first, second, arrival]));
    const j = await byRcid(q, rec2.rcid!);
    expect(j.decisions.map((r) => r.request_id).sort()).toEqual(['e2', 'e3']);
  });
});

describe('índice parcial de ledger_error', () => {
  it('existe e cobre só reason = ledger_error', async () => {
    const [ix] = await q.query<{ indexdef: string }>(`select indexdef from pg_indexes where indexname = 'decision_log_ledger_error'`);
    expect(ix?.indexdef).toMatch(/where \(?\(?reason = 'ledger_error'/i);
  });
});

describe('recoveredTotals: card de recuperação', () => {
  const rc = 'rc_lx3k9z1a2b';
  const arrive = (id: string, ts: number, rcid = rc) =>
    reqInput({ requestId: id, ts, host: 'meusite.com.br', path: `/lp?rcid=${rcid}` });
  const win = [new Date(T0 - 1000), new Date(T0 + 3_600_000)] as const;

  it('refresh da página de recuperação (mesmo rcid, 3 chegadas) conta UMA recuperação', async () => {
    await ingest(q, [
      beaconRow({ id: 'bx', ts: T0, body: { ...B3, rc, d: 1 } }),
      ...(await edgeRows([arrive('a1', T0 + 10), arrive('a2', T0 + 20), arrive('a3', T0 + 30)])),
    ]);
    expect(await recoveredTotals(q, ...win)).toEqual({ recovered: 1, arrivals: 3 });
  });

  it('rcid inventado (sem beacon) ou de beacon com d=0 não conta como recuperação', async () => {
    await ingest(q, [
      beaconRow({ id: 'bx', ts: T0, body: { ...B3, rc, d: 0 } }),
      ...(await edgeRows([arrive('a1', T0 + 10), arrive('a2', T0 + 20, 'rc_inventado1')])),
    ]);
    expect(await recoveredTotals(q, ...win)).toEqual({ recovered: 0, arrivals: 2 });
  });

  it('beacon repetido para o mesmo rc não multiplica; beacon stale (rc null) não junta', async () => {
    await ingest(q, [
      beaconRow({ id: 'b1', ts: T0, body: { ...B3, rc, d: 1 } }),
      beaconRow({ id: 'b2', ts: T0 + 1, body: { ...B3, rc, d: 1 } }),
      beaconRow({ id: 'b3', ts: T0 + 2, body: { ...B3, v: 2, rc: 'rc_stale0001', d: 1 } }),
      ...(await edgeRows([arrive('a1', T0 + 10), arrive('a2', T0 + 20, 'rc_stale0001')])),
    ]);
    expect(await recoveredTotals(q, ...win)).toEqual({ recovered: 1, arrivals: 2 });
  });

  it('duas recuperações distintas somam duas; fora da janela não conta', async () => {
    await ingest(q, [
      beaconRow({ id: 'b1', ts: T0, body: { ...B3, rc, d: 1 } }),
      beaconRow({ id: 'b2', ts: T0 + 1, body: { ...B3, rc: 'rc_outro0001', d: 1 } }),
      ...(await edgeRows([arrive('a1', T0 + 10), arrive('a2', T0 + 20, 'rc_outro0001')])),
    ]);
    expect((await recoveredTotals(q, ...win)).recovered).toBe(2);
    expect(await recoveredTotals(q, new Date(0), new Date(1))).toEqual({ recovered: 0, arrivals: 0 });
  });
});

describe('ledgerHealth: alerta de fail-open do ledger', () => {
  const NOW = new Date(T0 + 10 * 60_000);
  const rowsAt = async (n: number, errors: number, startTs: number) => {
    const out: RequestInput[] = [];
    for (let i = 0; i < n; i++) out.push(reqInput({ requestId: `h${i}`, ts: startTs + i, host: 'meusite.com.br', ip: `198.51.${i % 250}.9` }));
    const rows = await edgeRows(out);
    // marca `errors` das linhas como fail-open do ledger (o pipeline real é coberto nos testes do core)
    for (const r of rows.slice(0, errors)) if (r.kind === 'decision') (r.record as { reason: string }).reason = 'ledger_error';
    return rows;
  };

  it('sem decisões: sem alerta, taxa 0', async () => {
    expect(await ledgerHealth(q, NOW)).toMatchObject({ total: 0, errors: 0, rate: 0, alert: false, lastErrorAt: null });
  });

  it('acima de 1% com decisões suficientes: alerta e último erro', async () => {
    await ingest(q, await rowsAt(100, 3, NOW.getTime() - 120_000));
    const h = await ledgerHealth(q, NOW);
    expect(h).toMatchObject({ total: 100, errors: 3, alert: true, windowMin: 5 });
    expect(h.rate).toBeCloseTo(0.03);
    expect(h.lastErrorAt).toBeInstanceOf(Date);
  });

  it('exatamente 1% não alerta; abaixo de 1% não alerta', async () => {
    await ingest(q, await rowsAt(100, 1, NOW.getTime() - 120_000));
    expect((await ledgerHealth(q, NOW)).alert).toBe(false);
  });

  it('poucas decisões (menos de 20) não alertam mesmo com 100% de falha', async () => {
    await ingest(q, await rowsAt(5, 5, NOW.getTime() - 60_000));
    expect(await ledgerHealth(q, NOW)).toMatchObject({ total: 5, errors: 5, alert: false });
  });

  it('só olha os últimos 5 minutos', async () => {
    await ingest(q, await rowsAt(100, 50, NOW.getTime() - 20 * 60_000));
    expect(await ledgerHealth(q, NOW)).toMatchObject({ total: 0, errors: 0, alert: false });
  });

  it('listDecisions filtra por motivo', async () => {
    await ingest(q, await rowsAt(30, 4, NOW.getTime() - 120_000));
    expect(await listDecisions(q, { reason: 'ledger_error' })).toHaveLength(4);
  });
});

describe('REDUZIDA no log e nos cartões', () => {
  const T = Date.UTC(2026, 11, 6, 12, 0, 0);
  const red = (id: string, action: 'reduced' | 'served'): EdgeLogRow => ({
    kind: 'decision',
    input: reqInput({ requestId: id, ts: T }),
    action,
    status: 200,
    record: {
      requestId: id, ts: T, host: 'clone.io', path: '/oferta', search: '', location: null, rcid: null, inputHash: 'h'.repeat(64),
      decision: 'REDUZIDA', reason: 'rule', rule: 'rule:x', origin: 'clone', trafficOrigin: 'outros', fp: `fp${id}`,
      policy: { action: 'allow', reason: 'none', crawler: null }, rateLimitApplied: false, score: 10, scorePhase: 1, signals: {},
      bucket: null, effectivePct: null, obs: { touch: 'returning', capCount: null, ruleId: 'x' }, configVersion: 'v',
    } as never,
  });

  it('aceita REDUZIDA, conta só a variante servida em `reduced` e filtra por decisão', async () => {
    await ingest(q, [red('r1', 'reduced'), red('r2', 'reduced'), red('r3', 'served')]);
    const t = await overviewTotals(q, new Date(T - 1000), new Date(T + 1000));
    expect(t).toMatchObject({ requests: 3, reduced: 2, redirected: 0 });
    expect((await listDecisions(q, { decision: 'REDUZIDA' })).map((r) => r.request_id).sort()).toEqual(['r1', 'r2', 'r3']);
    expect((await listDecisions(q, { action: 'reduced' })).map((r) => r.request_id).sort()).toEqual(['r1', 'r2']);
  });

  it('REDUZIDA nunca entra em "recuperados": sem rcid, mesmo com beacon d=1 de outro carregamento', async () => {
    await ingest(q, [red('r1', 'reduced'), beaconRow({ id: 'bx', ts: T, body: { ...B3, rc: 'rc_lx3k9z1a2b', d: 1 } })]);
    expect(await recoveredTotals(q, new Date(T - 1000), new Date(T + 1000))).toEqual({ recovered: 0, arrivals: 0 });
  });

  it('REDUZIDA = página segura: com location e SEM rcid é aceita; com rcid ou COMPLETA com location, o banco recusa', async () => {
    const ok = red('r8', 'reduced');
    (ok as { record: { location: string | null } }).record.location = 'https://seguro.example/p';
    await expect(ingest(q, [ok])).resolves.toBeDefined();
    expect((await listDecisions(q, { decision: 'REDUZIDA' })).map((r) => r.request_id)).toContain('r8');
    const comRcid = red('r9', 'reduced');
    (comRcid as { record: { location: string | null; rcid: string | null } }).record.location = 'https://seguro.example/p';
    (comRcid as { record: { rcid: string | null } }).record.rcid = 'rc_abc123';
    await expect(ingest(q, [comRcid])).rejects.toThrow();
    const completa = red('r10', 'served');
    (completa as { record: { decision: string; location: string | null } }).record.decision = 'COMPLETA';
    (completa as { record: { location: string | null } }).record.location = 'https://x/';
    await expect(ingest(q, [completa])).rejects.toThrow();
  });
});
