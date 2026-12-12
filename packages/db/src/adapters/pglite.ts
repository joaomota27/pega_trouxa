import type { PGlite } from '@electric-sql/pglite';
import type { Sql } from '../sql';

interface Runner {
  query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec(text: string): Promise<unknown>;
}

function wrap(r: Runner, tx: Sql['tx']): Sql {
  return {
    query: async <T>(text: string, params?: readonly unknown[]) =>
      (await r.query<T>(text, params ? [...params] : undefined)).rows,
    exec: async (text) => {
      await r.exec(text);
    },
    tx,
  };
}

function inner(t: Runner): Sql {
  const self: Sql = wrap(t, (fn) => fn(self));
  return self;
}

export function fromPglite(db: PGlite): Sql {
  return wrap(db as unknown as Runner, (fn) => db.transaction((t) => fn(inner(t as unknown as Runner))));
}
