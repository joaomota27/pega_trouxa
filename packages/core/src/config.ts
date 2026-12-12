import type { AllocationConfig } from './allocation';
import { invalidIpEntry, type AllowConfig } from './allowlist';
import type { PolicyConfig } from './ai-policy';
import { isOwnHost, normalizeHost } from './clone';
import { buildRedirectUrl } from './params';
import { isValidScope, parseCondition, type Rule } from './rule-eval';
import { TRAFFIC_ORIGINS, type TrafficOrigin } from './traffic-origin';
import { DEFAULT_WEIGHTS, type SignalName, type Weights } from './score';
import type { PolicyAction } from './types';

export interface DesvioConfig extends AllowConfig, PolicyConfig {
  /** hash/versão do snapshot; vai no log para o replay */
  version: string;
  /** domínios próprios (exato ou subdomínio) */
  ownHosts: readonly string[];
  /**
   * Domínios de PÁGINA SEGURA (`domains.kind = safe`): quem chega neles recebe a página do host e o edge não decide nada
   * (sem regra, alocação, score nem política). Nunca se sobrepõem a `ownHosts`.
   */
  safeHosts: readonly string[];
  datacenterAsns: readonly number[];
  weights: Partial<Weights>;
  allocation: AllocationConfig;
  /** destino de recuperação do 302 */
  recoveryUrl: string;
  /** requisições/min por fingerprint quando a política é rate_limit */
  rateLimitPerMin: number;
  /** beacons com v menor são descartados (revogação: só para snippet ativamente prejudicial) */
  snippetMinVersion: number;
  /** versão atual do snippet; beacons entre min e current são aceitos como `stale` */
  snippetCurrentVersion: number;
  /** regras ativas, em ordem de avaliação; só valem no retorno do fingerprint, em origem clone */
  rules: readonly Rule[];
  /**
   * Como pedir a variante REDUZIDA à origem: o edge acrescenta `?param=value` à requisição que faz à origem
   * (nunca header). null = sem variante: regra REDUZIDA degrada para COMPLETA (`variant_unavailable`).
   */
  variant: VariantConfig | null;
  /**
   * Página alternativa (sem preço) por domínio próprio: host → URL https. Em REDUZIDA, o edge busca ESTA página
   * no lugar de pedir `?param=value` à origem. Sem entrada para o host, vale a variante por query.
   */
  safePages: Readonly<Record<string, string>>;
}

export interface VariantConfig {
  param: string;
  value: string;
}

const VARIANT_TOKEN = /^[A-Za-z0-9_-]{1,32}$/;

/** Config inválida de um jeito que não deve passar em silêncio (ex.: IP fora do suporte). */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function checkIps(field: string, list: string[] | null): string[] | null {
  for (const e of list ?? []) {
    const why = invalidIpEntry(e);
    if (why) throw new ConfigError(`${field}: "${e}": ${why}`);
  }
  return list;
}

/** ASNs de cloud/datacenter comuns. Editável no painel. */
export const DEFAULT_DATACENTER_ASNS: readonly number[] = [
  16509, 14618, 396982, 8075, 14061, 16276, 24940, 63949, 20473,
];

export function defaultConfig(overrides: Partial<DesvioConfig> = {}): DesvioConfig {
  return {
    version: 'default',
    ownHosts: [],
    ownIps: [],
    ownAsns: [],
    clientIps: [],
    clientAsns: [],
    datacenterAsns: DEFAULT_DATACENTER_ASNS,
    weights: {},
    aiPolicy: 'block',
    rateLimitAt: 70,
    rateLimitPerMin: 30,
    snippetMinVersion: 1,
    snippetCurrentVersion: 3,
    rules: [],
    variant: null,
    safePages: {},
    safeHosts: [],
    allocation: { paused: false, globalPct: 0, epoch: 1, hourlyCap: 1000, ttlSec: 86400 },
    recoveryUrl: 'https://example.invalid/',
    ...overrides,
  };
}

const strList = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null;
const numList = (v: unknown): number[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as number[]) : null;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export const MAX_RULES = 100;

function parseRules(raw: unknown, onIssue: (m: string) => void): Rule[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    onIssue('rules: lista esperada; nenhuma regra aplicada');
    return [];
  }
  const out: Rule[] = [];
  for (const [i, r] of raw.entries()) {
    if (out.length >= MAX_RULES) {
      onIssue(`rules: mais de ${MAX_RULES}; o excedente foi ignorado`);
      break;
    }
    const o = (typeof r === 'object' && r !== null ? r : {}) as Record<string, unknown>;
    const label = `rules[${i}]${typeof o['id'] === 'string' ? ` (${o['id']})` : ''}`;
    if (typeof o['id'] !== 'string' || o['id'] === '' || typeof o['name'] !== 'string') {
      onIssue(`${label}: id/name inválidos; regra ignorada`);
      continue;
    }
    if (o['action'] !== 'COMPLETA' && o['action'] !== 'ENCAMINHAR' && o['action'] !== 'REDUZIDA' && o['action'] !== 'REDIRECIONAR') {
      onIssue(`${label}: action inválida; regra ignorada`);
      continue;
    }
    if (o['action'] === 'REDIRECIONAR' && (typeof o['target'] !== 'string' || buildRedirectUrl(o['target'], '') === null)) {
      onIssue(`${label}: REDIRECIONAR exige target https válido; regra ignorada`);
      continue;
    }
    if (o['scope'] !== undefined && o['scope'] !== null && !isValidScope(o['scope'])) {
      onIssue(`${label}: scope inválido (começa com /, sem ? nem espaço, até 128); regra ignorada`);
      continue;
    }
    try {
      const rule: Rule = { id: o['id'], name: o['name'], action: o['action'], condition: parseCondition(o['condition']) };
      if (o['action'] === 'REDIRECIONAR') rule.target = o['target'] as string;
      if (typeof o['scope'] === 'string') rule.scope = o['scope'];
      out.push(rule);
    } catch (e) {
      onIssue(`${label}: ${e instanceof Error ? e.message : String(e)}; regra ignorada`);
    }
  }
  return out;
}

/**
 * Valida o snapshot vindo do KV. Lança ConfigError para IP não-IPv4 em ownIps/clientIps e para
 * recoveryUrl cujo host não está em ownHosts. Regra malformada invalida SÓ aquela regra: sai da
 * lista e `onIssue` recebe o motivo (a config continua valendo).
 * Devolve null se o essencial faltar ou estiver
 * inválido; o edge então só repassa para a origem (nunca redireciona às cegas).
 * Campos opcionais inválidos caem no padrão.
 */
export function parseConfig(raw: unknown, onIssue: (message: string) => void = () => undefined): DesvioConfig | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const d = defaultConfig();

  const ownHosts = strList(o['ownHosts']);
  if (typeof o['version'] !== 'string' || !ownHosts || ownHosts.length === 0) return null;
  if (typeof o['recoveryUrl'] !== 'string') return null;
  try {
    const u = new URL(o['recoveryUrl']);
    if (u.protocol !== 'https:') return null;
    // O destino de recuperação TEM que ser domínio próprio: senão a chegada seria tratada como
    // clone (snippet/alocação) e redirecionaria de novo. O catch relança ConfigError (não vira null).
    if (!isOwnHost(u.hostname, ownHosts)) {
      throw new ConfigError(`recoveryUrl: host "${u.hostname}" não está em ownHosts`);
    }
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    return null;
  }

  const a = (typeof o['allocation'] === 'object' && o['allocation'] !== null
    ? o['allocation']
    : {}) as Record<string, unknown>;
  const allocation: AllocationConfig = {
    paused: a['paused'] === true,
    globalPct: clamp(num(a['globalPct']) ?? d.allocation.globalPct, 0, 100),
    epoch: Math.trunc(num(a['epoch']) ?? d.allocation.epoch),
    hourlyCap: Math.max(0, Math.trunc(num(a['hourlyCap']) ?? d.allocation.hourlyCap)),
    ttlSec: Math.max(60, Math.trunc(num(a['ttlSec']) ?? d.allocation.ttlSec)),
  };

  const originPct: Partial<Record<TrafficOrigin, number>> = {};
  const rawOrigin = a['originPct'];
  if (typeof rawOrigin === 'object' && rawOrigin !== null && !Array.isArray(rawOrigin)) {
    for (const k of TRAFFIC_ORIGINS) {
      const v = num((rawOrigin as Record<string, unknown>)[k]);
      if (v !== null) originPct[k] = clamp(v, 0, 100);
    }
  }
  if (Object.keys(originPct).length > 0) allocation.originPct = originPct;

  const rawVariant = o['variant'];
  let variant: VariantConfig | null = null;
  if (rawVariant !== undefined && rawVariant !== null) {
    const v = rawVariant as Record<string, unknown>;
    if (typeof v === 'object' && typeof v['param'] === 'string' && typeof v['value'] === 'string' && VARIANT_TOKEN.test(v['param']) && VARIANT_TOKEN.test(v['value'])) {
      variant = { param: v['param'], value: v['value'] };
    } else {
      onIssue('variant: esperado { param, value } com [A-Za-z0-9_-] até 32; variante desligada');
    }
  }

  // Hosts de página segura: nunca em ownHosts (nem por sufixo, nos dois sentidos).
  const safeHosts = strList(o['safeHosts']) ?? [];
  for (const sh of safeHosts) {
    if (isOwnHost(sh, ownHosts)) throw new ConfigError(`safeHosts: "${sh}" está coberto por ownHosts; host safe nunca é próprio`);
  }
  for (const oh of ownHosts) {
    if (isOwnHost(oh, safeHosts)) throw new ConfigError(`ownHosts: "${oh}" está coberto por safeHosts; host safe nunca é próprio`);
  }

  // Página segura por domínio próprio: https, e o host da URL TEM que ser safe. Violação = ConfigError (bloqueia carga e publish).
  const safePages: Record<string, string> = {};
  const rawPages = o['safePages'];
  if (typeof rawPages === 'object' && rawPages !== null && !Array.isArray(rawPages)) {
    for (const [h, u] of Object.entries(rawPages)) {
      const host = normalizeHost(h);
      if (!ownHosts.some((x) => normalizeHost(x) === host)) throw new ConfigError(`safePages[${h}]: o domínio não está em ownHosts`);
      let url: URL;
      try {
        url = new URL(String(u));
      } catch {
        throw new ConfigError(`safePages[${h}]: URL inválida`);
      }
      if (url.protocol !== 'https:') throw new ConfigError(`safePages[${h}]: a página segura precisa ser https`);
      if (!isOwnHost(url.hostname, safeHosts)) throw new ConfigError(`safePages[${h}]: o host "${url.hostname}" não é um domínio do tipo safe`);
      safePages[host] = url.toString();
    }
  }

  const weights: Partial<Weights> = {};
  if (typeof o['weights'] === 'object' && o['weights'] !== null) {
    for (const [k, v] of Object.entries(o['weights'])) {
      if (k in DEFAULT_WEIGHTS && typeof v === 'number' && Number.isFinite(v)) {
        weights[k as SignalName] = v;
      }
    }
  }

  const policies: readonly PolicyAction[] = ['allow', 'rate_limit', 'block'];
  const ai = policies.find((p) => p === o['aiPolicy']) ?? d.aiPolicy;

  return {
    version: o['version'],
    ownHosts,
    ownIps: checkIps('ownIps', strList(o['ownIps'])) ?? d.ownIps,
    ownAsns: numList(o['ownAsns']) ?? d.ownAsns,
    clientIps: checkIps('clientIps', strList(o['clientIps'])) ?? d.clientIps,
    clientAsns: numList(o['clientAsns']) ?? d.clientAsns,
    datacenterAsns: numList(o['datacenterAsns']) ?? d.datacenterAsns,
    weights,
    aiPolicy: ai,
    rateLimitAt: clamp(num(o['rateLimitAt']) ?? d.rateLimitAt, 0, 100),
    rateLimitPerMin: Math.max(1, Math.trunc(num(o['rateLimitPerMin']) ?? d.rateLimitPerMin)),
    snippetMinVersion: Math.max(0, Math.trunc(num(o['snippetMinVersion']) ?? d.snippetMinVersion)),
    snippetCurrentVersion: Math.max(
      Math.max(0, Math.trunc(num(o['snippetMinVersion']) ?? d.snippetMinVersion)),
      Math.trunc(num(o['snippetCurrentVersion']) ?? d.snippetCurrentVersion),
    ),
    rules: parseRules(o['rules'], onIssue),
    variant,
    safePages,
    safeHosts,
    allocation,
    recoveryUrl: o['recoveryUrl'],
  };
}

/** Página alternativa do host (ou do domínio próprio que o cobre, subdomínios valem). null = sem página alternativa. */
export function safePageFor(cfg: Pick<DesvioConfig, 'safePages'>, host: string): string | null {
  const h = normalizeHost(host);
  let best: string | null = null;
  let bestLen = -1;
  for (const [k, u] of Object.entries(cfg.safePages ?? {})) {
    if ((h === k || h.endsWith(`.${k}`)) && k.length > bestLen) {
      best = u;
      bestLen = k.length;
    }
  }
  return best;
}

/** REDUZIDA tem como ser servida: variante por query ou página alternativa para este host. */
export const canReduce = (cfg: Pick<DesvioConfig, 'variant' | 'safePages'>, host: string): boolean => cfg.variant !== null || safePageFor(cfg, host) !== null;

/** O host é de página segura (exato ou subdomínio de um safeHost)? */
export const isSafeHost = (cfg: Pick<DesvioConfig, 'safeHosts'>, host: string): boolean => isOwnHost(host, cfg.safeHosts ?? []);
