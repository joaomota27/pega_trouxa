import { serverBucket } from './fingerprint';
import type { Ledger } from './ledger';
import type { TrafficOrigin } from './traffic-origin';
import type { Decision, Origin, Reason } from './types';

export interface AllocationConfig {
  paused: boolean;
  /** 0-100 */
  globalPct: number;
  /** muda para resetar buckets */
  epoch: number;
  /** teto de encaminhamentos por hora, por origem */
  hourlyCap: number;
  /** janela do fingerprint (24h = 86400) */
  ttlSec: number;
  /** teto de percentual por origem do tráfego; vale o MENOR entre `globalPct` e o da origem */
  originPct?: Partial<Record<TrafficOrigin, number>>;
}

export interface AllocResult {
  decision: Decision;
  reason: Reason;
  bucket: number | null;
  effectivePct: number | null;
  touch: 'new' | 'returning' | null;
  capCount: number | null;
}

const clampPct = (n: number): number => Math.max(0, Math.min(100, n));

/** Valor efetivo = MENOR entre global e origem (origem opcional: fase 2). */
export function effectivePct(globalPct: number, originPct?: number): number {
  return clampPct(originPct === undefined ? globalPct : Math.min(globalPct, originPct));
}

export function hourKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 13).replace(/[-T]/g, '');
}

export function spinKey(origin: Origin | string, ms: number): string {
  return `spin:${origin}:${hourKey(ms)}`;
}

/**
 * Consome uma vaga do teto por hora da origem (contador compartilhado entre alocação por bucket e
 * regra ENCAMINHAR). Devolve a contagem e se estourou. LedgerError propaga: o chamador abre para COMPLETA.
 */
export async function takeCap(
  origin: Origin | string,
  nowMs: number,
  cfg: AllocationConfig,
  ledger: Ledger,
): Promise<{ capCount: number; over: boolean }> {
  const capCount = await ledger.incr(spinKey(origin, nowMs), 3600 * 2);
  return { capCount, over: capCount > cfg.hourlyCap };
}

/**
 * Alocação só por RETORNO de fingerprint. Primeiro hit é sempre COMPLETA,
 * mesmo com 100%. Vale no edge. Exceção decidida: o snippet de clone (sem edge)
 * redireciona localmente no primeiro hit; ver packages/snippet/NOTES.md.
 */
export async function allocate(
  args: { fp: string; nowMs: number; origin: Origin; originPct?: number; touch?: 'new' | 'returning' },
  cfg: AllocationConfig,
  ledger: Ledger,
): Promise<AllocResult> {
  // `touch` já feito pelo chamador (o pipeline precisa dele antes das regras); senão faz aqui.
  const touch = args.touch ?? (await ledger.touch(args.fp, cfg.ttlSec));
  const base = { bucket: null, effectivePct: null, touch, capCount: null } as const;

  if (touch === 'new') return { ...base, decision: 'COMPLETA', reason: 'first_hit' };
  if (cfg.paused) return { ...base, decision: 'COMPLETA', reason: 'alloc_paused' };

  const pct = effectivePct(cfg.globalPct, args.originPct);
  const bucket = serverBucket(args.fp, cfg.epoch);
  if (bucket >= pct) {
    return { ...base, bucket, effectivePct: pct, decision: 'COMPLETA', reason: 'bucket_out' };
  }

  const { capCount, over } = await takeCap(args.origin, args.nowMs, cfg, ledger);
  if (over) {
    return { touch, bucket, effectivePct: pct, capCount, decision: 'COMPLETA', reason: 'hourly_cap' };
  }
  return { touch, bucket, effectivePct: pct, capCount, decision: 'ENCAMINHAR', reason: 'alloc_hit' };
}
