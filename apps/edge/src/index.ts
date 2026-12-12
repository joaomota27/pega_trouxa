import { ConsoleSink, QueueSink } from './adapters/sinks';
import { KvConfigSource } from './adapters/kv-config';
import { UpstashLedger } from './adapters/upstash';
import type { Env } from './env';
import { handleQueue, type QueueBatch } from './consumer';
import { createHandler } from './handler';
import { FailingLedger } from '@desvio/core';
import type { Ctx } from './ports';
import { makeUpstream, type Upstream } from './upstream';

type Handler = (request: Request, ctx: Ctx) => Promise<Response>;

let cached: { env: Env; handle: Handler } | null = null;

/** Ledger ausente (sem Upstash configurado): sempre falha, o pipeline abre para COMPLETA. */
const brokenLedger = new FailingLedger('LEDGER_DOWN');

function build(env: Env): Handler {
  const upstream: Upstream = makeUpstream(env.ORIGIN_URL);
  const config = env.CONFIG
    ? new KvConfigSource(env.CONFIG, 'config', 30_000, Date.now, (e) => console.error('config_load_failed', e))
    : { get: () => Promise.resolve(null) };
  const ledger =
    env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN
      ? new UpstashLedger(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN)
      : brokenLedger;
  const sink = env.LOG_QUEUE ? new QueueSink(env.LOG_QUEUE) : new ConsoleSink();
  return createHandler({
    config,
    ledger,
    sink,
    upstream,
    now: () => Date.now(),
    newId: () => crypto.randomUUID(),
    onError: (e) => console.error('decide_failed', e),
  });
}

export default {
  fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    if (!cached || cached.env !== env) cached = { env, handle: build(env) };
    return cached.handle(request, ctx);
  },
  /** Consumidor da fila `desvio-log`: entrega os lotes ao painel (ver consumer.ts). */
  queue(batch: QueueBatch, env: Env): Promise<void> {
    return handleQueue(batch, env, (m) => console.error('log_consumer', m));
  },
};
