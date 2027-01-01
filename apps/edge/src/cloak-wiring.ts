import { parseCampaign, type Campaign } from '@desvio/core';
import type { ClickSink, CloneDeps } from './cloak';
import type { Env } from './env';
import type { Ledger } from './ports';

export interface Wiring {
  ledger: Ledger;
  now: () => number;
  newId: () => string;
  /** mesmo sink do handler: clique e decisão caem na mesma fila */
  clicks: ClickSink;
}

/**
 * Liga o cloaker às bindings reais. `parseCampaign` lança ConfigError em snapshot torto:
 * aqui isso vira null e o /go manda para o fallback, em vez de decidir com dado ruim.
 */
export function makeCloneDeps(env: Env, w: Wiring): CloneDeps {
  return {
    campaigns: {
      async get(slug: string): Promise<Campaign | null> {
        const raw = env.CONFIG ? await env.CONFIG.get(`c:${slug}`, 'json') : null;
        if (raw === null) return null;
        try {
          return parseCampaign(raw);
        } catch {
          return null;
        }
      },
    },
    ledger: w.ledger,
    clicks: w.clicks,
    fallbackUrl: env.FALLBACK_URL ?? 'https://example.invalid/',
    now: w.now,
    newId: w.newId,
  };
}
