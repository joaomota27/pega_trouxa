import { inputHash } from './input-hash';
import { LedgerError, type Ledger } from './ledger';
import type { DesvioConfig } from './config';
import { decide, type DecisionRecord } from './pipeline';
import type { RequestInput } from './types';

export interface LogRow {
  input: RequestInput;
  record: DecisionRecord;
}

/** Ledger que devolve o que o log observou: o estado externo vira dado. */
export function recordedLedger(obs: DecisionRecord['obs']): Ledger {
  return {
    touch: () => (obs.error ? Promise.reject(new LedgerError(obs.error)) : Promise.resolve(obs.touch ?? 'new')),
    incr: () => (obs.error ? Promise.reject(new LedgerError(obs.error)) : Promise.resolve(obs.capCount ?? 0)),
  };
}

export interface ReplayResult {
  ok: boolean;
  diff: string[];
  /** null quando o inputHash do log não bate: a entrada nem é reexecutada */
  record: DecisionRecord | null;
}

const FIELDS = [
  'decision',
  'reason',
  'rule',
  'origin',
  'trafficOrigin',
  'fp',
  'score',
  'bucket',
  'effectivePct',
  'host',
  'path',
  'search',
  'location',
  'rcid',
  'inputHash',
  'rateLimitApplied',
] as const;

/** Reexecuta o pipeline com a entrada e o estado de ledger do log e compara. */
export async function replay(row: LogRow, cfg: DesvioConfig): Promise<ReplayResult> {
  const h = await inputHash(row.input);
  if (h !== row.record.inputHash) {
    return {
      ok: false,
      diff: [`inputHash: log=${row.record.inputHash} entrada=${h}`],
      record: null,
    };
  }
  const record = await decide(row.input, cfg, recordedLedger(row.record.obs));
  const diff: string[] = [];
  for (const f of FIELDS) {
    // registros gravados antes do campo existir contam como true (rate limit aplicado)
    const logged = f === 'rateLimitApplied' ? (row.record[f] ?? true) : row.record[f];
    if (record[f] !== logged) diff.push(`${f}: log=${String(logged)} replay=${String(record[f])}`);
  }
  if (record.policy.action !== row.record.policy.action) {
    diff.push(`policy: log=${row.record.policy.action} replay=${record.policy.action}`);
  }
  if (cfg.version !== row.record.configVersion) {
    diff.push(`configVersion: log=${row.record.configVersion} replay=${cfg.version}`);
  }
  return { ok: diff.length === 0, diff, record };
}
