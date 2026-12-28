import type { Env } from './env';

/** Lotes idempotentes para o painel. Falha em um lote não derruba os outros. */
export async function consume(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  if (!env.INGEST_TOKEN) {
    batch.ackAll();
    return;
  }
  const res = await fetch(`${env.INGEST_URL}/api/ingest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.INGEST_TOKEN}` },
    body: JSON.stringify({ rows: batch.messages.map((m) => m.body) }),
  });
  if (res.ok) batch.ackAll();
  else batch.retryAll();
}
