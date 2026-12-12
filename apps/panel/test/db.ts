import { PGlite } from '@electric-sql/pglite';
import { fromPglite, loadMigrations, migrate, type Sql } from '@desvio/db';

export async function testDb(): Promise<Sql> {
  const q = fromPglite(new PGlite());
  await migrate(q, loadMigrations(new URL('../../../packages/db/migrations/', import.meta.url)));
  return q;
}
