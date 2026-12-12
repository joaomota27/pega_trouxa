import type { RequestInput } from './types';

/**
 * Plataformas de anúncio e buscadores: SEMPRE COMPLETA.
 * Lista fixa no código. O painel não edita nem remove entradas daqui.
 * Forjar um desses UAs rende a página COMPLETA e dispensa o rate limit e a alocação
 * (a allowlist roda depois do bloqueio de IA, que ela nunca isenta).
 */
export const PLATFORM_UA: readonly RegExp[] = Object.freeze([
  /facebookexternalhit/i,
  /facebot/i,
  /adsbot-google/i,
  /mediapartners-google/i,
  /googlebot/i,
  /google-inspectiontool/i,
  /bingbot/i,
  /adidxbot/i,
  /tiktokspider/i,
  // ByteDance: pode ser o revisor de anúncios do TikTok. O edge responde 429 a rate_limit e 403 a
  // bloqueio de IA; qualquer um dos dois derrubaria a revisão. Fica aqui, não na lista de IA.
  /bytespider/i,
]);

/** Meta (AS32934) e Google (AS15169). */
export const PLATFORM_ASNS: readonly number[] = Object.freeze([32934, 15169]);

/** Meta. Referer da biblioteca só vale com corroboração: UA de crawler ou este ASN. */
export const META_ASNS: ReadonlySet<number> = new Set([32934]);

export function isCrawlerUa(ua: string): boolean {
  return PLATFORM_UA.some((re) => re.test(ua));
}

export interface AllowConfig {
  ownIps: readonly string[];
  ownAsns: readonly number[];
  clientIps: readonly string[];
  clientAsns: readonly number[];
}

export interface AllowResult {
  hit: boolean;
  rule: string | null;
}

const NO_HIT: AllowResult = { hit: false, rule: null };

/**
 * Allowlist de IP é IPv4-only. Devolve o motivo da recusa, ou null se a entrada é válida:
 * IPv4 literal ou IPv4/máscara 0-32. IPv6 e IPv4 mapeado (contêm ':') são recusados.
 */
export function invalidIpEntry(entry: string): string | null {
  if (entry.includes(':')) return 'IPv6 e IPv4 mapeado não são suportados';
  const [addr = '', mask, extra] = entry.split('/');
  if (extra !== undefined) return 'formato inválido';
  if (v4ToInt(addr) === null) return 'IPv4 inválido';
  if (mask !== undefined) {
    const bits = Number(mask);
    if (mask === '' || !Number.isInteger(bits) || bits < 0 || bits > 32) return 'máscara fora de 0-32';
  }
  return null;
}

export function ipInList(ip: string, list: readonly string[]): boolean {
  for (const entry of list) {
    if (!entry.includes('/')) {
      if (entry === ip) return true;
      continue;
    }
    const [base = '', bitsStr = ''] = entry.split('/');
    const bits = Number(bitsStr);
    const a = v4ToInt(ip);
    const b = v4ToInt(base);
    if (a === null || b === null || !Number.isInteger(bits) || bits < 0 || bits > 32) continue;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if (((a & mask) >>> 0) === ((b & mask) >>> 0)) return true;
  }
  return false;
}

function v4ToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const o = [m[1], m[2], m[3], m[4]].map(Number) as [number, number, number, number];
  if (o.some((n) => n > 255)) return null;
  return ((o[0] << 24) | (o[1] << 16) | (o[2] << 8) | o[3]) >>> 0;
}

/**
 * Referer parseado, só pelo host (nunca includes, nunca caminho: o navegador costuma
 * entregar só a origem entre sites). Sozinho não prova nada; ver checkAllowlist.
 */
export function isAdLibraryReferer(referer: string | undefined): boolean {
  if (!referer) return false;
  try {
    const host = new URL(referer).hostname;
    return host === 'facebook.com' || host.endsWith('.facebook.com');
  } catch {
    return false;
  }
}

export function checkAllowlist(
  input: RequestInput,
  uaRaw: string,
  cfg: AllowConfig,
): AllowResult {
  const metaAsn = input.asn !== undefined && META_ASNS.has(input.asn);
  // Referer sozinho NÃO allowlista: é o clique humano de quem achou o anúncio.
  if (isAdLibraryReferer(input.headers['referer']) && (isCrawlerUa(uaRaw) || metaAsn)) {
    return { hit: true, rule: 'platform_referer' };
  }
  if (isCrawlerUa(uaRaw)) return { hit: true, rule: 'platform_ua' };
  if (input.asn !== undefined && PLATFORM_ASNS.includes(input.asn)) {
    return { hit: true, rule: 'platform_asn' };
  }
  if (ipInList(input.ip, cfg.ownIps)) return { hit: true, rule: 'own_ip' };
  if (input.asn !== undefined && cfg.ownAsns.includes(input.asn)) return { hit: true, rule: 'own_asn' };
  if (ipInList(input.ip, cfg.clientIps)) return { hit: true, rule: 'client_ip' };
  if (input.asn !== undefined && cfg.clientAsns.includes(input.asn)) {
    return { hit: true, rule: 'client_asn' };
  }
  return NO_HIT;
}
