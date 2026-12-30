import type { DesvioConfig, EdgeLogRow, EnforcedAction, Ledger } from '@desvio/core';
import type { ClickRow } from './cloak';

export type { Ledger };

/** Snapshot de config. null = ausente/inválida → o edge só repassa para a origem. */
export interface ConfigSource {
  get(): Promise<DesvioConfig | null>;
}

export type { EnforcedAction };
/** Nome histórico, mantido: o handler e os testes importam `LogRow`. */
export type LogRow = EdgeLogRow;
/** O que trafega na LOG_QUEUE: decisão, beacon e clique. */
export type EdgeRow = LogRow | ClickRow;

export interface LogSink {
  write(row: LogRow): Promise<void>;
}

export interface Ctx {
  waitUntil(p: Promise<unknown>): void;
}
