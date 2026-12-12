import type { Sql } from '../sql';

/** Formas mínimas de pg.Pool / pg.PoolClient: evita acoplar os tipos do pacote ao driver. */
export interface PgClientLike {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}
export interface PgPoolLike extends PgClientLike {
  connect(): Promise<PgClientLike & { release(): void }>;
}

function wrap(c: PgClientLike, tx: Sql['tx']): Sql {
  return {
    query: async <T>(text: string, params?: readonly unknown[]) =>
      (await c.query(text, params ? [...params] : undefined)).rows as T[],
    exec: async (text) => {
      await c.query(text);
    },
    tx,
  };
}

export function fromPg(pool: PgPoolLike): Sql {
  return wrap(pool, async (fn) => {
    const client = await pool.connect();
    const self: Sql = wrap(client, (f) => f(self));
    try {
      await client.query('begin');
      const out = await fn(self);
      await client.query('commit');
      return out;
    } catch (e) {
      await client.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  });
}
