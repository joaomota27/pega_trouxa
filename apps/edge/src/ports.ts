import type { DesvioConfig, EdgeLogRow, EnforcedAction, Ledger } from '@desvio/core';

export type { Ledger };

/** Snapshot de config. null = ausente/inválida → o edge só repassa para a origem. */
export interface ConfigSource {
  get(): Promise<DesvioConfig | null>;
}

export type { EnforcedAction };
export type LogRow = EdgeLogRow;

export interface LogSink {
  write(row: LogRow): Promise<void>;
}

export interface Ctx {
  waitUntil(p: Promise<unknown>): void;
}
