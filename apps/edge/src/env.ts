/** Tipos mínimos dos bindings, sem depender de @cloudflare/workers-types. */
export interface KVLike {
  get(key: string, type: 'json'): Promise<unknown>;
}

export interface QueueLike {
  send(message: unknown): Promise<void>;
}

export interface Env {
  CONFIG?: KVLike;
  LOG_QUEUE?: QueueLike;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  /** origem para proxy; ausente = repassa a requisição como veio */
  ORIGIN_URL?: string;
  /** consumidor da fila de log: rota de ingestão do painel e o token compartilhado */
  INGEST_URL?: string;
  INGEST_TOKEN?: string;
  /** destino do /go quando o snapshot da campanha não existe: precisa ser absoluto */
  FALLBACK_URL?: string;
}
