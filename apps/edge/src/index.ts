import { createHandler } from './handler';
import { makeCloneDeps } from './cloak-wiring';
import { consume } from './consumer';
import { createConfig, createLedger, createSink } from './adapters/local';
import { fetchUpstream } from './upstream';
import type { Env } from './env';
import type { Ctx } from './ports';

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const now = () => Date.now();
    const newId = () => crypto.randomUUID();

    const ledger = createLedger(env);
    const upstream = fetchUpstream(env.ORIGIN_URL ?? '');

    const handler = createHandler({
      config: createConfig(env),
      ledger,
      sink: createSink(env),
      upstream,
      now,
      newId,
      onError: (e) => console.error('pipeline', e),
      clone: makeCloneDeps(env, { ledger, now, newId }),
    });

    return handler(request, ctx as unknown as Ctx);
  },

  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    await consume(batch, env);
  },
};
