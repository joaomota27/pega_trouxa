import { parseConfig, type DesvioConfig, type Ledger } from '@desvio/core';
import type { Env } from '../env';
import type { ConfigSource, EdgeRow, LogSink } from '../ports';

async function cmd(env: Env, ...args: (string | number)[]): Promise<unknown> {
  const res = await fetch(`${env.UPSTASH_REDIS_REST_URL}/${args.map((a) => encodeURIComponent(String(a))).join('/')}`, {
    headers: { authorization: `Bearer ${env.UPSTASH_REDIS_REST_TOKEN}` },
    signal: AbortSignal.timeout(1500),
  });
  if (!res.ok) throw new Error(`upstash ${res.status}`);
  const body = (await res.json()) as { result?: unknown };
  return body.result ?? null;
}

/**
 * Ledger do Upstash. O cast no fim é de propósito: se o `Ledger` do core tiver métodos além de
 * touch/incr (o takeCap da alocação usa), o tsc não acusa aqui — confira `packages/core/src/ledger.ts`
 * e acrescente o que faltar antes de subir para produção.
 */
export function createLedger(env: Env): Ledger {
  const l = {
    async touch(fp: string, ttlSec: number): Promise<'new' | 'returning'> {
      const r = await cmd(env, 'SET', `fp:${fp}`, '1', 'NX', 'EX', ttlSec);
      return r === null ? 'returning' : 'new';
    },
    async incr(key: string, ttlSec: number): Promise<number> {
      const n = Number((await cmd(env, 'INCR', key)) ?? 0);
      await cmd(env, 'EXPIRE', key, ttlSec, 'NX');
      return n;
    },
    async get(key: string): Promise<number> {
      return Number((await cmd(env, 'GET', key)) ?? 0);
    },
  };
  return l as unknown as Ledger;
}

export function createConfig(env: Env): ConfigSource {
  let cache: { at: number; cfg: DesvioConfig | null } | null = null;
  return {
    async get(): Promise<DesvioConfig | null> {
      if (!env.CONFIG) return null;
      // 30 s: o snapshot publicado muda por publish explícito, não precisa ir ao KV por requisição.
      if (cache !== null && Date.now() - cache.at < 30_000) return cache.cfg;
      const raw = await env.CONFIG.get('config', 'json');
      let cfg: DesvioConfig | null = null;
      try {
        cfg = raw === null ? null : parseConfig(raw, () => undefined);
      } catch {
        cfg = null;
      }
      cache = { at: Date.now(), cfg };
      return cfg;
    },
  };
}

export function createSink(env: Env): LogSink {
  return {
    async write(row: EdgeRow): Promise<void> {
      if (!env.LOG_QUEUE) {
        console.log(JSON.stringify(row));
        return;
      }
      await env.LOG_QUEUE.send(row);
    },
  };
}