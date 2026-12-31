import { canonicalJson, cyrb53, parseConfig, type DesvioConfig } from '@desvio/core';
import { recordAudit, type Actor } from './audit';
import { campaignBodies, type CampaignBody } from './campaigns';
import { jsonDiff, type DiffEntry } from './diff';
import { getSettings, updateAllocation } from './settings';
import { json, type Sql } from './sql';

export class ConfigBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigBuildError';
  }
}

/** Versão = hash do conteúdo (sem o próprio campo version): mesma config, mesma versão. */
export function versionOf(cfg: DesvioConfig): string {
  const { version: _v, ...rest } = cfg;
  const s = canonicalJson(rest);
  return 'c' + cyrb53(s).toString(36) + cyrb53(s, 11).toString(36);
}

/**
 * Domínios ativos + configurações → DesvioConfig validado pelo MESMO parseConfig do edge.
 * Lança ConfigError (IP fora do suporte) ou ConfigBuildError (sem domínio, recoveryUrl ruim).
 */
export async function buildConfig(q: Sql): Promise<DesvioConfig> {
  // Leituras independentes: em paralelo, uma ida e volta ao banco em vez de três em sequência.
  const [domains, settings, active] = await Promise.all([
    q.query<{ host: string; kind: 'own' | 'safe'; safe_url: string | null }>('select host, kind, safe_url from domains where enabled order by host'),
    getSettings(q),
    q.query<{ id: string; name: string; condition: unknown; action: string; target: string | null; scope: string | null }>(
      `select id, name, condition, action, target, scope from rules where status = 'active' order by position`,
    ),
  ]);
  const issues: string[] = [];
  const cfg = parseConfig(
    { ...settings, version: 'pending', ownHosts: domains.filter((d) => d.kind === 'own').map((d) => d.host), safeHosts: domains.filter((d) => d.kind === 'safe').map((d) => d.host), safePages: Object.fromEntries(domains.filter((d) => d.kind === 'own' && d.safe_url).map((d) => [d.host, d.safe_url])), rules: active.map(({ target, scope, ...r }) => ({ ...r, ...(target === null ? {} : { target }), ...(scope === null ? {} : { scope }) })) },
    (m) => issues.push(m),
  );
  // No painel o rigor é total: regra ativa inválida bloqueia a publicação (no edge só ela é descartada).
  if (cfg && issues.length > 0) throw new ConfigBuildError(`regra ativa inválida: ${issues.map((m) => m.replace(/; regra ignorada$/, '')).join('; ')}`);
  if (!cfg) throw new ConfigBuildError('config inválida: cadastre ao menos um domínio ativo e um recoveryUrl https');
  return { ...cfg, version: versionOf(cfg) };
}

/**
 * Grava o snapshot imutável e o marca como ativo (um só). Mesma versão já ativa = nada a
 * fazer, sem auditor
