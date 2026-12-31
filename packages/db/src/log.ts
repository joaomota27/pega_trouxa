import { parseAttribution, type ClickRow, type DecisionRecord, type EdgeLogRow, type LogRow, type RequestInput } from '@desvio/core';
import { iso, json, type Sql } from './sql';

type DecisionRow = Extract<EdgeLogRow, { kind: 'decision' }>;
type BeaconRow = Extract<EdgeLogRow, { kind: 'beacon' }>;

async function insertDecision(q: Sql, row: DecisionRow): Promise<number> {
  const { input, record: r } = row;
  const out = await q.query(
    `insert into decision_log (ts, request_id, host, path, country, asn, fp, score, decision, reason, rule, origin,
       action, status, policy_action, bucket, effective_pct, rcid, location, attribution, signals,
       input_hash, config_version, input, record)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21::jsonb,$22,$23,$24::jsonb,$25::jsonb)
     on conflict (ts, request_id) do nothing returning 1`,
    [
      iso(r.ts), r.requestId, r.host, r.path, input.country ?? null, input.asn ?? null, r.fp, r.score, r.decision,
      r.reason, r.rule, r.origin, row.action, row.status, r.policy.action, r.bucket,
      r.effectivePct === null ? null : Math.round(r.effectivePct), r.rcid, r.location,
      json(parseAttribution(r.search)), json(r.signals), r.inputHash, r.configVersion, json(input), json(r),
    ],
  );
  return out.length;
}

async function insertBeacon(q: Sql, row: BeaconRow): Promise<number> {
  const b = row.beacon;
  const out = await q.query(
    `insert into beacon_log (ts, request_id, fp, country, asn, ok, reason, v, stale, host, b, d, r, tz, sw, rc, atr,
       consistent, config_version)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18,$19)
     on conflict (ts, request_id) do nothing returning 1`,
    [
      iso(row.ts), row.requestId, row.fp, row.country, row.asn, row.ok, row.reason, b?.v ?? null, b?.stale ?? false,
      b?.host ?? null, b?.b ?? null, b?.d ?? null, b?.r ?? null, b?.tz ?? null, b?.sw ?? null,
      b?.stale ? null : (b?.rc ?? null),
      // atr vira objeto com as cinco chaves; o texto cru (v2 inclusive) nunca é gravado
      json(b ? parseAttribution(b.atr) : {}),
      row.consistent, row.configVersion,
    ],
  );
  return out.length;
}

async function insertClick(q: Sql, row: ClickRow): Promise<number> {
  const out = await q.query(
    `insert into clicks (campaign_id, ts, verdict, delivered, code, shadow, test, country, asn, as_org, ua, referer, search, fp, rcid)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     on conflict do nothing returning 1`,
    [
      row.campaignId, iso(row.ts), row.verdict, row.delivered, row.code, row.shadow, row.test,
      row.country, row.asn, row.asOrg, row.ua, row.referer, row.search, row.fp, row.rcid,
    ],
  );
  return out.length;
}

/** Consumidor da fila de log. Idempotente: reentrega não duplica ((ts, request_id) é a chave). */
export function ingest(q: Sql, rows: readonly EdgeLogRow[]): Promise<{ decisions: number; beacons: number; clicks: number }> {
  return q.tx(async (t) => {
    let decisions = 0;
    let beacons = 0;
    let clicks = 0;
    for (const row of rows) {
      if (row.kind === 'decision') decisions += await insertDecision(t, row);
      else if (row.kind === 'beacon') beacons += await insertBeacon(t, row);
      else clicks += await insertClick(t, row);
    }
    return { decisions, beacons, clicks };
  });
}
