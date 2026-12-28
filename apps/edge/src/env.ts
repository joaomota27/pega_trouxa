import type { EdgeRow } from './ports';

export interface Env {
  CONFIG: KVNamespace;
  LOG_QUEUE: Queue<EdgeRow>;
  UPSTASH_REDIS_REST_URL: string;
  UPSTASH_REDIS_REST_TOKEN: string;
  INGEST_URL: string;
  INGEST_TOKEN: string;
  ORIGIN_URL?: string;
  /** destino do /go quando o snapshot da campanha não existe: precisa ser absoluto */
  FALLBACK_URL?: string;
}
