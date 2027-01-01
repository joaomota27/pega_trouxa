import type { EdgeLogRow } from '@desvio/core';

/** Formas mínimas da API de consumo de filas do Cloudflare. */
export interface QueueMessage {
  readonly body: unknown;
}
export interface QueueBatch {
  readonly messages: readonly QueueMessage[];
  ackAll(): void;
  retryAll(): void;
}

export interface ConsumerEnv {
  /** https://painel…/api/ingest */
  INGEST_URL?: string;
  INGEST_TOKEN?: string;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
const CHUNK = 100;

/**
 * Entrega o lote de log ao painel. Reentrega é segura (a ingestão é idempotente):
 *  - 2xx: confirma;
 *  - 4xx (lote malformado, token errado): CONFIRMA e registra, porque repetir nunca resolve e
 *    a fila ficaria travada para sempre;
 *  - 5xx e falha de rede: devolve o lote para nova tentativa.
 */
export async function handleQueue(
  batch: QueueBatch,
  env: ConsumerEnv,
  onError: (msg: string) => void = () => undefined,
  doFetch: Fetch = (u, i) => fetch(u, i),
): Promise<void> {
  if (!env.INGEST_URL || !env.INGEST_TOKEN) {
    onError('INGEST_URL/INGEST_TOKEN ausentes: lote devolvido à fila');
    batch.retryAll();
    return;
  }
  const rows = batch.messages.map((m) => m.body) as EdgeLogRow[];
  try {
    for (let i = 0; i < rows.length; i += CHUNK) {
      const res = await doFetch(env.INGEST_URL, {
        method: 'POST',
        headers: { authorization: `Bearer ${env.INGEST_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ rows: rows.slice(i, i + CHUNK) }),
      });
      if (res.ok) continue;
      if (res.status >= 400 && res.status < 500) {
        onError(`ingestão recusou o lote (HTTP ${res.status}); descartado para não travar a fila`);
        continue;
      }
      onError(`ingestão indisponível (HTTP ${res.status}); lote devolvido`);
      batch.retryAll();
      return;
    }
    batch.ackAll();
  } catch (e) {
    onError(`falha de rede na ingestão: ${e instanceof Error ? e.message : String(e)}`);
    batch.retryAll();
  }
}
