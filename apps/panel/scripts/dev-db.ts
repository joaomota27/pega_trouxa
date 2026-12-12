// Postgres de desenvolvimento (binário embutido), persistente em apps/panel/.devdb.
// Aplica as migrations e o seed. Fica rodando até Ctrl+C.
// Uso: npm run dev:db -w apps/panel
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fromPg, loadMigrations, migrate, seedDev, type PgPoolLike } from '@desvio/db';
import EmbeddedPostgres from 'embedded-postgres';
import pkg from 'pg';

const dir = fileURLToPath(new URL('../.devdb/data', import.meta.url));
const port = Number(process.env['DEV_DB_PORT'] ?? 54330);
const fresh = !existsSync(dir);
const server = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'desvio-dev', port, persistent: true });

if (fresh) await server.initialise();
await server.start();
if (fresh) await server.createDatabase('desvio');

const url = `postgres://postgres:desvio-dev@127.0.0.1:${port}/desvio`;
const pool = new pkg.Pool({ connectionString: url });
const q = fromPg(pool as unknown as PgPoolLike);
const applied = await migrate(q, loadMigrations(new URL('../../../packages/db/migrations/', import.meta.url)));
const { version } = await seedDev(q);
await pool.end();
console.log(`DEV_DB_READY migrations=${applied.length} config=${version}`);
console.log(`DATABASE_URL=${url}`);

const stop = async () => {
  await server.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => undefined, 1 << 30);
