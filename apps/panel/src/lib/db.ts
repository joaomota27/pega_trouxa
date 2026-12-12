import 'server-only';
import { fromPg, type PgPoolLike, type Sql } from '@desvio/db';
import pg from 'pg';
import { env } from './env';

declare global {
  // eslint-disable-next-line no-var
  var __desvioPool: pg.Pool | undefined;
}

/** Um pool por processo (sobrevive ao hot reload do dev). */
export function sql(): Sql {
  globalThis.__desvioPool ??= new pg.Pool({ connectionString: env.databaseUrl(), max: 10 });
  return fromPg(globalThis.__desvioPool as unknown as PgPoolLike);
}
