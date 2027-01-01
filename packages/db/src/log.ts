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

export interface HourRow {
  hour: Date;
  requests: number;
  visitors: number;
  avg_score: number;
  served: number;
  redirected: number;
  /** variante REDUZIDA efetivamente servida */
  reduced: number;
  blocked: number;
  rate_limited: number;
  clone: number;
}

/** Série por hora para a visão geral. `visitors` = fingerprints distintos. */
export function overviewByHour(q: Sql, from: Date, to: Date): Promise<HourRow[]> {
  return q.query<HourRow>(
    `select date_trunc('hour', ts) as hour,
            count(*)::int as requests,
            count(distinct fp)::int as visitors,
            coalesce(avg(score), 0)::float8 as avg_score,
            (count(*) filter (where action = 'served'))::int as served,
            (count(*) filter (where action = 'redirected'))::int as redirected,
            (count(*) filter (where action = 'reduced'))::int as reduced,
            (count(*) filter (where action = 'blocked'))::int as blocked,
            (count(*) filter (where action = 'rate_limited'))::int as rate_limited,
            (count(*) filter (where origin = 'clone'))::int as clone
       from decision_log where ts >= $1::timestamptz and ts < $2::timestamptz
      group by 1 order by 1`,
    [from.toISOString(), to.toISOString()],
  );
}

export interface Totals {
  requests: number;
  visitors: number;
  avg_score: number;
  served: number;
  redirected: number;
  /** variante REDUZIDA efetivamente servida */
  reduced: number;
  blocked: number;
  rate_limited: number;
  clone: number;
}

/** Totais da janela inteira. `visitors` aqui é distinto na janela, não a soma das horas. */
export async function overviewTotals(q: Sql, from: Date, to: Date): Promise<Totals> {
  const [r] = await q.query<Totals>(
    `select count(*)::int as requests,
            count(distinct fp)::int as visitors,
            coalesce(avg(score), 0)::float8 as avg_score,
            (count(*) filter (where action = 'served'))::int as served,
            (count(*) filter (where action = 'redirected'))::int as redirected,
            (count(*) filter (where action = 'reduced'))::int as reduced,
            (count(*) filter (where action = 'blocked'))::int as blocked,
            (count(*) filter (where action = 'rate_limited'))::int as rate_limited,
            (count(*) filter (where origin = 'clone'))::int as clone
       from decision_log where ts >= $1::timestamptz and ts < $2::timestamptz`,
    [from.toISOString(), to.toISOString()],
  );
  return r ?? { requests: 0, visitors: 0, avg_score: 0, served: 0, redirected: 0, reduced: 0, blocked: 0, rate_limited: 0, clone: 0 };
}

export async function beaconTotals(q: Sql, from: Date, to: Date): Promise<{ beacons: number; stale: number; rejected: number; hosts: number }> {
  const [r] = await q.query<{ beacons: number; stale: number; rejected: number; hosts: number }>(
    `select (count(*) filter (where ok))::int as beacons,
            (count(*) filter (where ok and stale))::int as stale,
            (count(*) filter (where not ok))::int as rejected,
            count(distinct host)::int as hosts
       from beacon_log where ts >= $1::timestamptz and ts < $2::timestamptz`,
    [from.toISOString(), to.toISOString()],
  );
  return r ?? { beacons: 0, stale: 0, rejected: 0, hosts: 0 };
}

export interface RecoveredTotals {
  /** recuperações reais: rcid DISTINTO que casa com um beacon aceito de redirect (d = 1) */
  recovered: number;
  /** chegadas brutas no host de recuperação com rcid adotado (refresh e rcid copiado entram aqui, não em `recovered`) */
  arrivals: number;
}

/**
 * Card de recuperação. COUNT(DISTINCT rcid) + JOIN com beacon_log (ok, d = 1): o join descarta
 * rcid inventado ou copiado de outro lugar, o DISTINCT impede que um refresh vire recuperação nova.
 * Só conta chegadas (origin own); o rcid de ENCAMINHAR do edge não tem beacon e fica fora de propósito.
 * Beacon stale tem rc null e não participa da junção.
 */
export async function recoveredTotals(q: Sql, from: Date, to: Date): Promise<RecoveredTotals> {
  const [r] = await q.query<RecoveredTotals>(
    `select (select count(distinct d.rcid)
               from decision_log d
               join beacon_log b on b.rc = d.rcid and b.ok and b.d = 1
              where d.origin = 'own' and d.rcid is not null
                and d.ts >= $1::timestamptz and d.ts < $2::timestamptz)::int as recovered,
            (select count(*) from decision_log
              where origin = 'own' and rcid is not null
                and ts >= $1::timestamptz and ts < $2::timestamptz)::int as arrivals`,
    [from.toISOString(), to.toISOString()],
  );
  return r ?? { recovered: 0, arrivals: 0 };
}

/** Limiar operacional do fail-open do ledger: investigar acima de 1% das decisões em 5 minutos. */
export const LEDGER_ALERT = { windowMin: 5, rate: 0.01, minDecisions: 20 } as const;

export interface LedgerHealth {
  windowMin: number;
  total: number;
  errors: number;
  /** errors / total (0 sem decisões) */
  rate: number;
  /** passou do limiar com decisões suficientes para a taxa significar algo */
  alert: boolean;
  lastErrorAt: Date | null;
}

/**
 * Saúde do ledger pelo log: quantas decisões abriram para COMPLETA por `ledger_error` na janela.
 * Usa o índice parcial `decision_log_ledger_error`. Com menos de `minDecisions` decisões não alerta
 * (1 erro em 3 requisições não é taxa). É a visão do painel sobre o que o edge já gravou: se o edge
 * ou a fila estiverem parados, o log para junto e este número não enxerga.
 */
export async function ledgerHealth(q: Sql, now: Date = new Date()): Promise<LedgerHealth> {
  const from = new Date(now.getTime() - LEDGER_ALERT.windowMin * 60_000);
  const [r] = await q.query<{ total: number; errors: number; last_error_at: Date | null }>(
    `select count(*)::int as total,
            (count(*) filter (where reason = 'ledger_error'))::int as errors,
            max(ts) filter (where reason = 'ledger_error') as last_error_at
       from decision_log where ts >= $1::timestamptz and ts <= $2::timestamptz`,
    [from.toISOString(), now.toISOString()],
  );
  const total = r?.total ?? 0;
  const errors = r?.errors ?? 0;
  const rate = total === 0 ? 0 : errors / total;
  return {
    windowMin: LEDGER_ALERT.windowMin,
    total,
    errors,
    rate,
    alert: total >= LEDGER_ALERT.minDecisions && rate > LEDGER_ALERT.rate,
    lastErrorAt: r?.last_error_at ? new Date(r.last_error_at) : null,
  };
}

export interface DecisionFilter {
  from?: Date;
  to?: Date;
  decision?: 'COMPLETA' | 'ENCAMINHAR' | 'REDUZIDA';
  action?: 'served' | 'redirected' | 'blocked' | 'rate_limited' | 'reduced';
  host?: string;
  fp?: string;
  rcid?: string;
  /** motivo da decisão (ex.: ledger_error, rule, hourly_cap) */
  reason?: string;
  limit?: number;
}

export interface DecisionListRow {
  ts: Date;
  request_id: string;
  host: string;
  path: string;
  country: string | null;
  asn: number | null;
  fp: string;
  score: number;
  decision: string;
  reason: string;
  rule: string;
  origin: string;
  action: string;
  status: number;
  policy_action: string;
  rcid: string | null;
  signals: Record<string, number>;
}

/** Log ao vivo e filtros. Não traz `input`/`record` (pesados): use getReplayRow para um id. */
export function listDecisions(q: Sql, f: DecisionFilter = {}): Promise<DecisionListRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (f.from) add('ts >= ?::timestamptz', f.from.toISOString());
  if (f.to) add('ts < ?::timestamptz', f.to.toISOString());
  if (f.decision) add('decision = ?', f.decision);
  if (f.action) add('action = ?', f.action);
  if (f.host) add('host = ?', f.host);
  if (f.fp) add('fp = ?', f.fp);
  if (f.rcid) add('rcid = ?', f.rcid);
  if (f.reason) add('reason = ?', f.reason);
  params.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  return q.query<DecisionListRow>(
    `select ts, request_id, host, path, country, asn, fp, score, decision, reason, rule, origin, action, status,
            policy_action, rcid, signals
       from decision_log ${where.length ? 'where ' + where.join(' and ') : ''}
      order by ts desc limit $${params.length}`,
    params,
  );
}

/** A linha do log que o `replay` do core consome. */
export async function getReplayRow(q: Sql, requestId: string): Promise<LogRow | null> {
  const [row] = await q.query<{ input: RequestInput; record: DecisionRecord }>(
    'select input, record from decision_log where request_id = $1 order by ts desc limit 1',
    [requestId],
  );
  return row ?? null;
}

/** Junta as duas pontas de um clique recuperado: decisões do edge e beacons do snippet. */
export async function byRcid(
  q: Sql,
  rcid: string,
): Promise<{ decisions: DecisionListRow[]; beacons: Array<Record<string, unknown>> }> {
  return {
    decisions: await listDecisions(q, { rcid }),
    beacons: await q.query('select ts, request_id, fp, host, v, b, d, r, rc, atr from beacon_log where rc = $1 order by ts', [rcid]),
  };
}

export interface CloneRow {
  host: string;
  beacons: number;
  visitors: number;
  stale_beacons: number;
  first_seen: Date;
  last_seen: Date;
}

/** Inventário de clones: onde o snippet rodou (beacons aceitos), do mais ativo ao menos. */
export function cloneInventory(q: Sql, since?: Date): Promise<CloneRow[]> {
  return q.query<CloneRow>(
    `select host, count(*)::int as beacons, count(distinct fp)::int as visitors,
            (count(*) filter (where stale))::int as stale_beacons,
            min(ts) as first_seen, max(ts) as last_seen
       from beacon_log where ok and host is not null and ($1::timestamptz is null or ts >= $1::timestamptz)
      group by host order by beacons desc, host`,
    [since ? since.toISOString() : null],
  );
}

/** Aplica a retenção configurada (função purge_logs da migration 001). */
export async function purgeLogs(q: Sql): Promise<{ decisions: number; beacons: number }> {
  const [r] = await q.query<{ decision_deleted: string; beacon_deleted: string }>('select * from purge_logs()');
  return { decisions: Number(r?.decision_deleted ?? 0), beacons: Number(r?.beacon_deleted ?? 0) };
}
