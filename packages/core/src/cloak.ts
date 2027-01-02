import { detectAiCrawler } from './ai-policy';
import { deviceOf, normalize, type NormalizedClient } from './normalize';
import { checkReviewer, isAdLibraryReferer } from './reviewers';
import { isSpyReferer, SPY_ASNS, SPY_UA, VPN_ASNS } from './spy-tools';

export type Verdict = 'OFFER' | 'SAFE';

export type CloakCode =
  | 'campaign_paused'
  | 'plan_limit'
  | 'block_ip'
  | 'block_asn'
  | 'block_country'
  | 'block_ua'
  | 'reviewer_ua'
  | 'reviewer_referer'
  | 'spy_ua'
  | 'spy_referer'
  | 'spy_asn'
  | 'bot_ai'
  | 'no_ad_marker'
  | 'bot_headless'
  | 'bot_ua'
  | 'bot_no_ua'
  | 'emulated_mobile'
  | 'referer_library'
  | 'filter_country'
  | 'filter_language'
  | 'filter_device'
  | 'filter_vpn'
  | 'split'
  | 'default'
  | 'fail_open';

export interface CloakFilters {
  countries: { mode: 'allow' | 'block'; list: readonly string[] };
  languages: { mode: 'allow' | 'block'; list: readonly string[] };
  device: 'any' | 'mobile' | 'desktop';
  blockVpn: boolean;
  blockEmulated: boolean;
  blockSpyTools: boolean;
  blockReferer: boolean;
  blockBots: boolean;
  /** só entrega a oferta quando a URL traz marca de anúncio (utm_*, fbclid, gclid…) */
  onlyAds: boolean;
}

export interface CloakCampaign {
  id: string;
  slug: string;
  status: 'draft' | 'active' | 'paused' | 'archived';
  shadow: boolean;
  filters: CloakFilters;
  blockedIps: readonly string[];
  blockedAsns: readonly number[];
  blockedUas: readonly string[];
}

export interface CloakInput {
  ip: string;
  asn?: number;
  country?: string;
  headers: Readonly<Record<string, string>>;
  /** query string da URL do link (ex.: "?utm_source=meta&fbclid=...") */
  search?: string;
}

export interface CloakResult {
  verdict: Verdict;
  code: CloakCode;
  /** rótulo em português para o log; a tela nunca mostra o código cru */
  label: string;
  /** o que o visitante recebe de fato: em sombra é sempre OFFER */
  delivered: Verdict;
  shadow: boolean;
}

const LABELS: Readonly<Record<CloakCode, string>> = Object.freeze({
  campaign_paused: 'campanha pausada',
  plan_limit: 'limite do plano',
  block_ip: 'IP bloqueado',
  block_asn: 'ASN bloqueado',
  block_country: 'país bloqueado',
  block_ua: 'user-agent bloqueado',
  reviewer_ua: 'revisor de plataforma',
  reviewer_referer: 'revisor na biblioteca de anúncios',
  spy_ua: 'spy tool pelo user-agent',
  spy_referer: 'spy tool pelo referer',
  spy_asn: 'spy tool pela nuvem',
  bot_ai: 'robô de IA pelo user-agent',
  no_ad_marker: 'sem marca de anúncio no link',
  bot_headless: 'navegador sem interface',
  bot_ua: 'bot pelo user-agent',
  bot_no_ua: 'sem user-agent',
  emulated_mobile: 'celular emulado',
  referer_library: 'clique vindo de biblioteca',
  filter_country: 'fora do país',
  filter_language: 'fora do idioma',
  filter_device: 'aparelho fora do filtro',
  filter_vpn: 'VPN ou datacenter',
  split: 'sorteio do split',
  default: 'padrão',
  fail_open: 'erro interno, abriu',
});

const AD_PARAMS = new Set(['fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'msclkid', 'li_fat_id', 'twclid', 'yclid', 'kwai_click_id']);

/** true quando a query traz algum parâmetro que plataformas de anúncio acrescentam no clique. */
export function hasAdMarker(search: string | undefined): boolean {
  if (!search) return false;
  for (const [k, v] of new URLSearchParams(search)) {
    if (v === '') continue;
    const n = k.toLowerCase();
    if (n.startsWith('utm_') || AD_PARAMS.has(n)) return true;
  }
  return false;
}

/** Códigos que entregam a OFERTA: o resto entrega a safe. */
const OPEN = new Set<CloakCode>(['split', 'default', 'fail_open']);

function make(code: CloakCode, shadow: boolean): CloakResult {
  const open = OPEN.has(code);
  return {
    verdict: open ? 'OFFER' : 'SAFE',
    code,
    label: LABELS[code],
    delivered: open || shadow ? 'OFFER' : 'SAFE',
    shadow,
  };
}

/**
 * Pipeline fixo, curto-circuito no primeiro match:
 * pausa → limite do plano → blocklist → revisor → spy tool → bot → celular emulado → filtros → OFFER.
 * Puro, sem I/O, nunca lança: erro inesperado abre para OFFER (fail_open).
 * Split e challenge ficam de fora de propósito: dependem de contador e de cookie, o chamador resolve.
 */
export function decideCloak(input: CloakInput, campaign: CloakCampaign): CloakResult {
  const shadow = campaign.shadow;
  try {
    if (campaign.status !== 'active') return make('campaign_paused', shadow);

    const c = normalize(input.headers);
    const referer = input.headers['referer'];

    if (campaign.blockedIps.includes(input.ip)) return make('block_ip', shadow);
    if (input.asn !== undefined && campaign.blockedAsns.includes(input.asn)) return make('block_asn', shadow);
    const country = campaign.filters.countries;
    if (country.mode === 'block' && input.country !== undefined && country.list.includes(input.country)) {
      return make('block_country', shadow);
    }
    if (campaign.blockedUas.some((re) => new RegExp(re, 'i').test(c.ua))) return make('block_ua', shadow);

    // Revisor: prioridade máxima, é para ele que a safe existe.
    const rev = checkReviewer(c.ua, referer, input.asn);
    if (rev.rule === 'reviewer_ua') return make('reviewer_ua', shadow);
    if (rev.rule === 'reviewer_referer') return make('reviewer_referer', shadow);

    if (campaign.filters.blockSpyTools) {
      if (SPY_UA.test(c.ua)) return make('spy_ua', shadow);
      if (isSpyReferer(referer)) return make('spy_referer', shadow);
      // Nuvem + navegador que não manda Client Hints = coletor, não pessoa.
      if (input.asn !== undefined && SPY_ASNS.includes(input.asn) && !c.hints.present) return make('spy_asn', shadow);
    }

    // Robô de IA conhecido (GPTBot, ClaudeBot, PerplexityBot…) nunca vê a oferta: vai para a safe.
    if (detectAiCrawler(c.uaNorm)) return make('bot_ai', shadow);

    if (campaign.filters.blockBots) {
      if (c.ua === '') return make('bot_no_ua', shadow);
      if (c.headless) return make('bot_headless', shadow);
      if (c.automationUa) return make('bot_ua', shadow);
    }

    // UA diz celular e o Client Hint diz desktop: DevTools em modo aparelho.
    if (campaign.filters.blockEmulated && c.mobile && c.hints.present && c.hints.mobile === false) {
      return make('emulated_mobile', shadow);
    }

    if (campaign.filters.blockReferer && isAdLibraryReferer(referer)) return make('referer_library', shadow);

    // Modo "só anúncio": acesso direto, link copiado ou sem marca de anúncio cai na safe.
    if (campaign.filters.onlyAds && !hasAdMarker(input.search)) return make('no_ad_marker', shadow);

    if (country.list.length > 0) {
      const inside = input.country !== undefined && country.list.includes(input.country);
      if (country.mode === 'allow' ? !inside : inside) return make('filter_country', shadow);
    }
    const lang = campaign.filters.languages;
    if (lang.list.length > 0) {
      const inside = c.lang !== '' && lang.list.includes(c.lang);
      if (lang.mode === 'allow' ? !inside : inside) return make('filter_language', shadow);
    }
    if (campaign.filters.device !== 'any' && campaign.filters.device !== deviceOf(c)) {
      return make('filter_device', shadow);
    }
    if (campaign.filters.blockVpn && input.asn !== undefined && VPN_ASNS.includes(input.asn)) {
      return make('filter_vpn', shadow);
    }

    return make('default', shadow);
  } catch {
    return make('fail_open', shadow);
  }
}

/** Split de teste A/B da oferta: `rnd` 0-99 do chamador, verdadeiro quando cai na variante B. */
export function inSplit(rnd: number, pct: number): boolean {
  return pct > 0 && rnd < pct;
}

export type { NormalizedClient };