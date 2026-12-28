import { parseCampaign, type Campaign } from '@desvio/core';
import type { ClickRow, CloneDeps } from './cloak';
import type { Ledger } from './ports';

export interface CloneEnv {
  CONFIG: KVNamespace;
  LOG_QUEUE: Queue<ClickRow>;
  /** precisa ser URL absoluta: Response.redirect exige */
  FALLBACK_URL?: string;
}

export interface Wiring {
  ledger: Ledger;
  now: () => number;
  newId: () => string;
}

/**
 * Liga o cloaker às bindings reais. `parseCampaign` lança ConfigError em snapshot torto:
 * aqui isso vira null, e o /go manda para o fallback em vez de decidir com dado ruim.
 */
export function makeCloneDeps(env: CloneEnv, w: Wiring): CloneDeps {
  return {
    campaigns: {
      async get(slug: string): Promise<Campaign | null> {
        const raw = await env.CONFIG.get(`c:${slug}`, 'json');
        if (raw === null) return null;
        try {
          return parseCampaign(raw);
        } catch {
          return null;
        }
      },
    },
    ledger: w.ledger,
    clicks: {
      async write(row: ClickRow): Promise<void> {
        await env.LOG_QUEUE.send(row);
      },
    },
    fallbackUrl: env.FALLBACK_URL ?? 'https://example.invalid/',
    now: w.now,
    newId: w.newId,
  };
}