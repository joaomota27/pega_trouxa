import { PGlite } from '@electric-sql/pglite';
import type { RequestInput } from '@desvio/core';
import pkg from 'pg';
import { afterAll } from 'vitest';
import { fromPg, fromPglite, loadMigrations, migrate, type Actor, type PgPoolLike, type Sql } from '../src';

export const MIGRATIONS = new URL('../migrations/', import.meta.url);
export const ACTOR: Actor = { id: null, label: 'teste@desvio.local' };

/** Postgres real quando a config vitest.pg.config.ts subiu o servidor; senão PGlite. */
const PG_BASE = process.env['DESVIO_PG_BASE'];
export const REAL_PG = PG_BASE !== undefined;

/** Acesso cru, para testes de schema que escrevem SQL direto. */
export interface Raw {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

const pools: pkg.Pool[] = [];
afterAll(async () => {
  await Promise.all(pools.splice(0).map((p) => p.end()));
});

let seq = 0;

/** Banco novo e VAZIO por chamada. */
export async function emptyDb(): Promise<{ q: Sql; raw: Raw }> {
  if (!PG_BASE) {
    const pg = new PGlite();
    return { q: fromPglite(pg), raw: pg as unknown as Raw };
  }
  const name = `t_${process.pid}_${Date.now().toString(36)}_${seq++}`;
  const admin = new pkg.Pool({ connectionString: `${PG_BASE}/postgres`, max: 1 });
  await admin.query(`create database "${name}"`);
  await admin.end();
  const pool = new pkg.Pool({ connectionString: `${PG_BASE}/${name}`, max: 4, idleTimeoutMillis: 200 });
  pools.push(pool);
  return { q: fromPg(pool as unknown as PgPoolLike), raw: { exec: (s) => pool.query(s), query: (s, p) => pool.query(s, p) } as Raw };
}

/** Banco novo com as migrations aplicadas pelo runner. */
export async function makeDb(): Promise<{ q: Sql; raw: Raw }> {
  const db = await emptyDb();
  await migrate(db.q, loadMigrations(MIGRATIONS));
  return db;
}

const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export function reqInput(over: Partial<RequestInput> = {}): RequestInput {
  return {
    requestId: 'r1',
    ts: Date.UTC(2026, 11, 6, 12, 0, 0),
    host: 'clone.example',
    ip: '203.0.113.10',
    asn: 64500,
    country: 'BR',
    path: '/lp',
    ...over,
    headers: {
      'user-agent': CHROME,
      accept: 'text/html',
      'accept-language': 'pt-BR,pt;q=0.9',
      'accept-encoding': 'gzip, br',
      'sec-fetch-mode': 'navigate',
      'sec-ch-ua': '"Chromium";v="124", "Google Chrome";v="124"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"Windows"',
      ...over.headers,
    },
  };
}
