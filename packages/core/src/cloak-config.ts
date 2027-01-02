import { ConfigError } from './config';
import type { CloakCampaign, CloakFilters } from './cloak';
import type { CloneGuard } from './clone-guard';

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export interface Campaign extends CloakCampaign {
  accountId: string;
  offerUrl: string;
  safeUrl: string;
  safeFallback: string | null;
  splitPct: number;
  challenge: boolean;
  cloneGuard: CloneGuard;
  /** segredo HMAC da conta, para assinar o retorno de clone */
  cloneSecret: string;
  version: string;
}

const DEFAULT_FILTERS: CloakFilters = {
  countries: { mode: 'allow', list: [] },
  languages: { mode: 'allow', list: [] },
  device: 'any',
  blockVpn: true,
  blockEmulated: true,
  blockSpyTools: true,
  blockReferer: true,
  blockBots: true,
  onlyAds: false,
};

const https = (v: unknown, field: string): string => {
  if (typeof v !== 'string') throw new ConfigError(`${field}: texto esperado`);
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new ConfigError(`${field}: URL inválida`);
  }
  if (u.protocol !== 'https:') throw new ConfigError(`${field}: precisa ser https`);
  return u.toString();
};

const strList = (v: unknown): string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : [];

const numList = (v: unknown): number[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as number[]) : [];

const clampPct = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.trunc(v))) : fallback;

/**
 * Valida o snapshot da campanha vindo do KV (chave `c:<slug>`). Lança ConfigError no que não pode
 * passar em silêncio (URL, slug, segredo); campo opcional torto cai no padrão. null = snapshot inútil,
 * o edge então redireciona para o fallback em vez de decidir às cegas.
 */
export function parseCampaign(raw: unknown): Campaign | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;

  const slug = o['slug'];
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return null;
  const id = o['id'];
  const accountId = o['accountId'];
  const version = o['version'];
  if (typeof id !== 'string' || typeof accountId !== 'string' || typeof version !== 'string') return null;

  const status = o['status'];
  if (status !== 'active' && status !== 'paused' && status !== 'draft' && status !== 'archived') return null;

  const offerUrl = https(o['offerUrl'], 'offerUrl');
  const safeUrl = https(o['safeUrl'], 'safeUrl');
  const fallbackRaw = o['safeFallback'];
  const safeFallback = fallbackRaw === undefined || fallbackRaw === null ? null : https(fallbackRaw, 'safeFallback');

  const f = (typeof o['filters'] === 'object' && o['filters'] !== null ? o['filters'] : {}) as Record<string, unknown>;
  const mode = (v: unknown): 'allow' | 'block' => (v === 'block' ? 'block' : 'allow');
  const countries = (typeof f['countries'] === 'object' && f['countries'] !== null ? f['countries'] : {}) as Record<string, unknown>;
  const languages = (typeof f['languages'] === 'object' && f['languages'] !== null ? f['languages'] : {}) as Record<string, unknown>;
  const dev = f['device'];
  const filters: CloakFilters = {
    countries: { mode: mode(countries['mode']), list: strList(countries['list']).map((s) => s.toUpperCase().slice(0, 2)) },
    languages: { mode: mode(languages['mode']), list: strList(languages['list']).map((s) => s.toLowerCase().slice(0, 5)) },
    device: dev === 'mobile' || dev === 'desktop' ? dev : 'any',
    blockVpn: f['blockVpn'] !== false,
    blockEmulated: f['blockEmulated'] !== false,
    blockSpyTools: f['blockSpyTools'] !== false,
    blockReferer: f['blockReferer'] !== false,
    blockBots: f['blockBots'] !== false,
    onlyAds: f['onlyAds'] === true,
  };

  const g = (typeof o['cloneGuard'] === 'object' && o['cloneGuard'] !== null ? o['cloneGuard'] : {}) as Record<string, unknown>;
  const gMode = g['mode'];
  const gTarget = g['target'];
  const cloneGuard: CloneGuard = {
    mode: gMode === 'beacon' || gMode === 'redirect' ? gMode : 'off',
    target: gTarget === 'safe' || gTarget === 'url' ? gTarget : 'backend',
    pct: clampPct(g['pct'], 40),
    firstHit: g['firstHit'] === true,
    hourlyCap: typeof g['hourlyCap'] === 'number' ? Math.max(0, Math.trunc(g['hourlyCap'])) : 200,
    paused: g['paused'] === true,
  };
  if (cloneGuard.target === 'url') cloneGuard.url = https(g['url'], 'cloneGuard.url');
  if (cloneGuard.mode !== 'off' && typeof o['cloneSecret'] !== 'string') {
    throw new ConfigError('cloneGuard ativo exige cloneSecret');
  }

  const campaign: Campaign = {
    id,
    accountId,
    slug,
    status,
    shadow: o['shadow'] === true,
    filters,
    blockedIps: strList(o['blockedIps']),
    blockedAsns: numList(o['blockedAsns']),
    blockedUas: strList(o['blockedUas']),
    offerUrl,
    safeUrl,
    safeFallback,
    splitPct: clampPct(o['splitPct'], 0),
    challenge: o['challenge'] === true,
    cloneGuard,
    cloneSecret: typeof o['cloneSecret'] === 'string' ? o['cloneSecret'] : '',
    version,
  };
  return campaign;
}

export { DEFAULT_FILTERS };
