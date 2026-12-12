import { parseConfig, type DesvioConfig } from '@desvio/core';
import type { KVLike } from '../env';
import type { ConfigSource } from '../ports';

/**
 * Lê o snapshot do KV e guarda no isolate por `ttlMs`. Erro de leitura reaproveita
 * o último snapshot válido; sem nenhum, devolve null (edge só repassa).
 */
export class KvConfigSource implements ConfigSource {
  private cached: { cfg: DesvioConfig | null; at: number } | null = null;

  constructor(
    private readonly kv: KVLike,
    private readonly key = 'config',
    private readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
    private readonly onError: (e: unknown) => void = () => undefined,
  ) {}

  async get(): Promise<DesvioConfig | null> {
    const t = this.now();
    if (this.cached && t - this.cached.at < this.ttlMs) return this.cached.cfg;
    try {
      const cfg = parseConfig(await this.kv.get(this.key, 'json'), (m) => this.onError(new Error(`config: ${m}`)));
      this.cached = { cfg, at: t };
      return cfg;
    } catch (e) {
      // Snapshot ruim ou KV fora: mantém o último válido, mas o erro não passa em silêncio.
      this.onError(e);
      this.cached = { cfg: this.cached?.cfg ?? null, at: t }; // não relê o KV a cada requisição
      return this.cached.cfg;
    }
  }
}
