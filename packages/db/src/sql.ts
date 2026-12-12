/** Superfície mínima de SQL que o pacote usa. Adaptadores: PGlite (teste/dev) e pg (produção). */
export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<T[]>;
  /** várias instruções, sem parâmetros (migrations) */
  exec(text: string): Promise<void>;
  /** transação; aninhar reaproveita a transação corrente */
  tx<R>(fn: (q: Sql) => Promise<R>): Promise<R>;
}

/** Valores jsonb sempre vão como string + cast `$n::jsonb`: nenhum driver os reinterpreta. */
export const json = (v: unknown): string => JSON.stringify(v);

export const iso = (ms: number): string => new Date(ms).toISOString();
