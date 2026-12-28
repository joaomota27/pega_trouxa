/**
 * Spy tools. Três sinais, do mais forte ao mais fraco: host do referer, UA que se identifica e
 * ASN de nuvem somado a navegador sem Client Hints (coletor automatizado em Chromium).
 * Lista curta de propósito: falso positivo manda comprador para a safe e custa dinheiro.
 */
export const SPY_REFERER_HOSTS: readonly string[] = Object.freeze([
  'adspy.com', 'bigspy.com', 'poweradspy.com', 'dropispy.com', 'adsector.io', 'mineadspy.com',
  'ppspy.com', 'adflex.io', 'anstrex.com', 'adheart.me', 'foreplay.co', 'socialpeta.com',
  'admobispy.com', 'adplexity.com', 'adclarity.com', 'whatrunswhere.com', 'spyover.com',
  'adspyder.io', 'adbeat.com', 'pathmatics.com', 'sensortower.com', 'apptica.com', 'spyfu.com',
  'adthena.com', 'magicbrief.com', 'motionapp.com', 'adsspy.com', 'spyhero.com', 'pipiads.com',
  'kalodata.com', 'fastmoss.com',
]);

export const SPY_UA =
  /adspy|bigspy|poweradspy|dropispy|anstrex|adplexity|spyover|adheart|foreplay|socialpeta|pipiads|kalodata|fastmoss|adspyder|adbeat|pathmatics|semrush|ahrefs|similarweb/i;

/** Nuvens onde as spy tools rodam o coletor. */
export const SPY_ASNS: readonly number[] = Object.freeze([396982, 15169, 16509, 14618, 8075, 14061, 24940, 16276]);

/**
 * ASN de VPN comercial. Heurística assumida: VPN corporativa e de roteador doméstico escapam, e
 * datacenter pega hospedagem legítima. Por isso é filtro opcional, nunca padrão duro.
 */
export const VPN_ASNS: readonly number[] = Object.freeze([
  9009, 212238, 136787, 206092, 51852, 62240, 42831, 204957, 8100, 29802, 61317,
  13335, 132203, 63949, 20473, 32244, 46844, 35913, 40676, 29854,
]);

export function refererHost(referer: string | undefined): string | null {
  if (!referer) return null;
  try {
    return new URL(referer).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

export function isSpyReferer(referer: string | undefined): boolean {
  const h = refererHost(referer);
  return h !== null && SPY_REFERER_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
}