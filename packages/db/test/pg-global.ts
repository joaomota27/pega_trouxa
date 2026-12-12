import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

/**
 * Sobe um Postgres REAL (binário 17.x do pacote embedded-postgres) numa porta livre e num
 * diretório temporário, uma vez por execução. Só entra pela config vitest.pg.config.ts.
 */
let server: EmbeddedPostgres | undefined;
let dir = '';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

export async function setup(): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), 'desvio-pg-'));
  const port = await freePort();
  server = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'desvio-test', port, persistent: false });
  await server.initialise();
  await server.start();
  process.env['DESVIO_PG_BASE'] = `postgres://postgres:desvio-test@127.0.0.1:${port}`;
}

export async function teardown(): Promise<void> {
  await server?.stop();
  rmSync(dir, { recursive: true, force: true });
}
