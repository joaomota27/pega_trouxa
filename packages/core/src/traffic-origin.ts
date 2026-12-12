/**
 * Origem do TRÁFEGO (de onde veio o clique), não confundir com `Origin` (own/clone, de quem é o host).
 * Classificada só pelos parâmetros da URL, na ordem fixa meta → google → tiktok → outros.
 * Serve à alocação por origem (menor entre global e origem) e ao campo `origin` das regras.
 */
export const TRAFFIC_ORIGINS = ['meta', 'google', 'tiktok', 'outros'] as const;
export type TrafficOrigin = (typeof TRAFFIC_ORIGINS)[number];

const META_SOURCES = new Set(['fb', 'facebook', 'ig', 'instagram', 'meta', 'fb_ads', 'facebook_ads']);
const GOOGLE_SOURCES = new Set(['google', 'adwords', 'google_ads', 'gads']);
const TIKTOK_SOURCES = new Set(['tiktok', 'tt', 'tiktok_ads']);

/** `search` com ou sem "?". Parâmetro de clique vence utm_source; empate resolvido pela ordem fixa. */
export function classifyOrigin(search: string): TrafficOrigin {
  const p = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const src = (p.get('utm_source') ?? '').trim().toLowerCase();
  if (p.has('fbclid') || META_SOURCES.has(src)) return 'meta';
  if (p.has('gclid') || GOOGLE_SOURCES.has(src)) return 'google';
  if (p.has('ttclid') || TIKTOK_SOURCES.has(src)) return 'tiktok';
  return 'outros';
}
