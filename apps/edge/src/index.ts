import { createHandler } from './handler';
import { makeCloneDeps } from './cloak-wiring';
import { handleQueue, type QueueBatch } from './consumer';
import { createConfig, createLedger, createSink } from './adapters/local';
import { makeUpstream } from './upstream';
import type { Env } from './env';
import type { Ctx } from './ports';

export default {
  async fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    const now = () => Date.now();
    const newId = () => crypto.randomUUID();
    const ledger = createLedger(env);
    const sink = createSink(env);

    const handler = createHandler({
      config: createConfig(env),
      ledger,
      sink,
      upstream: makeUpstream(env.ORIGIN_URL),
      now,
      newId,
      onError: (e) => console.error('pipeline', e),
      clone: makeCloneDeps(env, { ledger, now, newId, clicks: sink }),
    });

    return handler(request, ctx);
  },

  /** Consumidor da fila `desvio-log`: entrega os lotes ao painel (ver consumer.ts). */
  queue(batch: QueueBatch, env: Env): Promise<void> {
    return handleQueue(batch, env, (m) => console.error('log_consumer', m));
  },
};
