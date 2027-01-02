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
  // O endereço público é só do painel (link e código): não faz parte da config do edge nem vira pendência de publicação.
  const cfgSettings = { ...settings };
  delete cfgSettings['edgePublicUrl'];
  const cfg = parseConfig(
    { ...cfgSettings, version: 'pending', ownHosts: domains.filter((d) => d.kind === 'own').map((d) => d.host), safeHosts: domains.filter((d) => d.kind === 'safe').map((d) => d.host), safePages: Object.fromEntries(domains.filter((d) => d.kind === 'own' && d.safe_url).map((d) => [d.host, d.safe_url])), rules: active.map(({ target, scope, ...r }) => ({ ...r, ...(target === null ? {} : { target }), ...(scope === null ? {} : { scope }) })) },
    (m) => issues.push(m),
  );
  // No painel o rigor é total: regra ativa inválida bloqueia a publicação (no edge só ela é descartada).
  if (cfg && issues.length > 0) throw new ConfigBuildError(`regra ativa inválida: ${issues.map((m) => m.replace(/; regra ignorada$/, '')).join('; ')}`);
  if (!cfg) throw new ConfigBuildError('config inválida: cadastre ao menos um domínio ativo e um recoveryUrl https');
  return { ...cfg, version: versionOf(cfg) };
}

/**
 * Grava o snapshot imutável e o marca como ativo (um só). Mesma versão já ativa = nada a
 * fazer, sem auditoria. Quem empurra o `body` para o KV do edge é o chamador.
 */
export function publishConfig(q: Sql, actor: Actor): Promise<{ cfg: DesvioConfig; changed: boolean }> {
  return q.tx(async (t) => {
    const cfg = await buildConfig(t);
    const [active] = await t.query<{ version: string }>('select version from config_snapshots where active');
    if (active?.version === cfg.version) return { cfg, changed: false };
    await t.query(
      'insert into config_snapshots (version, body, created_by) values ($1, $2::jsonb, $3) on conflict (version) do nothing',
      [cfg.version, json(cfg), actor.id],
    );
    await t.query('update config_snapshots set active = false where active');
    await t.query('update config_snapshots set active = true where version = $1', [cfg.version]);
    await recordAudit(t, {
      actor,
      entity: 'config',
      entityId: cfg.version,
      action: 'publish',
      before: { version: active?.version ?? null },
      after: { version: cfg.version },
    });
    return { cfg, changed: true };
  });
}

export async function activeSnapshot(q: Sql): Promise<DesvioConfig | null> {
  const [row] = await q.query<{ body: DesvioConfig }>('select body from config_snapshots where active');
  return row?.body ?? null;
}

export interface RuleDiscards {
  version: string | null;
  /** regras no snapshot ativo */
  total: number;
  /** regras que o parser do edge aceita ao carregar esse snapshot */
  loaded: number;
  /** uma mensagem por regra descartada (ou erro que derrubou a config inteira) */
  discarded: string[];
}

/**
 * O que o parser do edge faria com o snapshot ATIVO: as regras que ele carrega e as que descarta, com
 * o motivo. É o mesmo `parseConfig` do edge sobre o corpo publicado: mostra o efeito de um parser
 * mais novo que o snapshot (ex.: campo removido da lista), mas NÃO confirma o que um edge real carregou.
 */
export async function ruleDiscards(q: Sql): Promise<RuleDiscards> {
  const body = await activeSnapshot(q);
  if (!body) return { version: null, total: 0, loaded: 0, discarded: [] };
  const discarded: string[] = [];
  const rawRules = (body as unknown as { rules?: unknown }).rules;
  const total = Array.isArray(rawRules) ? rawRules.length : 0;
  try {
    const cfg = parseConfig(body, (m) => discarded.push(m));
    if (!cfg) return { version: body.version, total, loaded: 0, discarded: ['a config inteira é inválida: o edge só repassa para a origem'] };
    return { version: body.version, total, loaded: cfg.rules.length, discarded };
  } catch (e) {
    return { version: body.version, total, loaded: 0, discarded: [`a config inteira falha ao carregar: ${e instanceof Error ? e.message : String(e)}`] };
  }
}

/** Reset de buckets = epoch + 1. Redistribui todos os fingerprints; audita como reset_buckets. */
export function resetBuckets(q: Sql, actor: Actor): Promise<number> {
  return q.tx(async (t) => {
    const cur = (await getSettings(t))['allocation'] as { epoch?: number } | undefined;
    const epoch = (cur?.epoch ?? 1) + 1;
    await updateAllocation(t, actor, { epoch }, { action: 'reset_buckets' });
    return epoch;
  });
}

export async function getSnapshot(q: Sql, version: string): Promise<DesvioConfig | null> {
  const [row] = await q.query<{ body: DesvioConfig }>('select body from config_snapshots where version = $1', [version]);
  return row?.body ?? null;
}

/**
 * Alterações ainda não publicadas: a config que seria publicada agora contra a ativa.
 * `error` traz o motivo quando ela nem constrói (ex.: sem domínio).
 */
export async function pendingChanges(
  q: Sql,
): Promise<{ pending: boolean; diff: DiffEntry[]; activeVersion: string | null; nextVersion: string | null; error: string | null }> {
  // Em paralelo: buildConfig pode lançar, então o snapshot ativo é lido antes e fora do try.
  const activeP = activeSnapshot(q);
  const nextP = buildConfig(q).then(
    (c) => ({ c }),
    (e: unknown) => ({ e }),
  );
  const active = await activeP;
  try {
    const r = await nextP;
    if ('e' in r) throw r.e;
    const next = r.c;
    const strip = (c: DesvioConfig | null) => (c ? { ...c, version: undefined } : {});
    return {
      pending: active?.version !== next.version,
      diff: jsonDiff(strip(active), strip(next)),
      activeVersion: active?.version ?? null,
      nextVersion: next.version,
      error: null,
    };
  } catch (e) {
    return { pending: false, diff: [], activeVersion: active?.version ?? null, nextVersion: null, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Corpos de campanha da conta para empurrar ao KV (chave `c:<slug>`). Separado do snapshot global:
 * campanha se publica sozinha, sem esperar config.
 */
export async function publishCampaigns(q: Sql, accountId: string): Promise<CampaignBody[]> {
  return campaignBodies(q, accountId);
}
