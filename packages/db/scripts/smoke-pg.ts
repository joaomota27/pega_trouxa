// Smoke test dos scripts REAIS (migrate, seed) contra um Postgres embutido descartável.
// Uso: npm run smoke:pg -w packages/db
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pkg from 'pg';

const dir = mkdtempSync(join(tmpdir(), 'desvio-smoke-'));
const port: number = await new Promise((resolve, reject) => {
  const s = createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => {
    const a = s.address();
    const p = typeof a === 'object' && a ? a.port : 0;
    s.close(() => resolve(p));
  });
});
const server = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'desvio-test', port, persistent: false });
let failed = false;
try {
  await server.initialise();
  await server.start();
  await server.createDatabase('smoke');
  const url = `postgres://postgres:desvio-test@127.0.0.1:${port}/smoke`;
  const run = (script: string, extra: Record<string, string> = {}): string =>
    execFileSync('npx', ['tsx', `scripts/${script}.ts`], {
      env: { ...process.env, DATABASE_URL: url, ...extra },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

  console.log('migrate #1:', run('migrate'));
  console.log('migrate #2:', run('migrate'));
  console.log('seed #1   :', run('seed'));
  console.log('seed #2   :', run('seed'));
  try {
    run('seed', { NODE_ENV: 'production' });
    throw new Error('seed deveria recusar NODE_ENV=production');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes('deveria recusar')) throw e;
    console.log('seed prod : recusado, como esperado');
  }

  const pool = new pkg.Pool({ connectionString: url });
  const n = async (sql: string) => Number((await pool.query<{ n: string }>(sql)).rows[0]?.n);
  const counts = {
    migrations: await n('select count(*) n from schema_migrations'),
    domains: await n('select count(*) n from domains'),
    activeSnapshots: await n('select count(*) n from config_snapshots where active'),
    audit: await n('select count(*) n from audit_log'),
    rules: await n('select count(*) n from rules'),
  };
  await pool.end();
  console.log('contagens :', JSON.stringify(counts));
  const ok = counts.migrations === 11 && counts.domains === 1 && counts.activeSnapshots === 1 && counts.rules === 1;
  if (!ok) throw new Error('contagens inesperadas');
  console.log('SMOKE OK');
} catch (e) {
  failed = true;
  console.error('SMOKE FALHOU:', e instanceof Error ? e.message : e);
} finally {
  await server.stop();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
