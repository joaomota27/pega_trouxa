/** Porta do ledger. Redis em produção (SET NX EX / INCR atômicos); memória em teste. */
export interface Ledger {
  /** Registra o fingerprint se novo. 'new' = primeira vez na janela de TTL. */
  touch(fp: string, ttlSec: number): Promise<'new' | 'returning'>;
  /** Incremento atômico; devolve o valor após incrementar. */
  incr(key: string, ttlSec: number): Promise<number>;
}

export type LedgerErrorCode = 'LEDGER_DOWN' | 'LEDGER_TIMEOUT';

/**
 * Único erro que o pipeline trata como "ledger fora": abre para COMPLETA.
 * Qualquer outro erro dentro da alocação é bug e propaga.
 */
export class LedgerError extends Error {
  constructor(
    readonly code: LedgerErrorCode,
    message?: string,
    cause?: unknown,
  ) {
    super(message ?? code);
    this.name = 'LedgerError';
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}
