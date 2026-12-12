import { createHash, timingSafeEqual } from 'node:crypto';
import { parseEdgeLogRows } from '@desvio/core';
import { ingest, type Sql } from '@desvio/db';

const MAX_BODY = 1_000_000;

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/**
 * POST de lotes de log vindos do consumidor da fila do edge. Autenticação por token compartilhado
 * (Bearer), comparado em tempo constante. Idempotente: o mesmo lote reenviado não duplica linhas.
 */
export async function handleIngest(req: Request, q: Sql, expectedToken: string | null): Promise<Response> {
  if (!expectedToken) return json(503, { error: 'ingestão desativada: defina INGEST_TOKEN (32+ caracteres)' });

  const given = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  if (!timingSafeEqual(digest(given), digest(expectedToken))) return json(401, { error: 'não autorizado' });

  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return json(413, { error: 'lote grande demais' });
  const text = await req.text();
  if (text.length > MAX_BODY) return json(413, { error: 'lote grande demais' });

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return json(400, { error: 'JSON inválido' });
  }
  const rows = (raw as { rows?: unknown } | null)?.rows;
  const parsed = parseEdgeLogRows(rows);
  if (!parsed.ok) return json(400, { error: parsed.error });

  return json(200, await ingest(q, parsed.rows));
}
