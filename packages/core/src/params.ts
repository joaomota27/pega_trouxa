export const PROPAGATED_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'ttclid',
  'msclkid',
  'li_fat_id',
  'twclid',
  'yclid',
  'kwai_click_id',
] as const;

/**
 * Parâmetros de campanha que seguem para o destino: a lista fixa de cliques de anúncio
 * mais qualquer `utm_*` personalizado (ex.: utm_creative, utm_adset). O resto é descartado.
 */
export function propagatedEntries(src: URLSearchParams): [string, string][] {
  const out: [string, string][] = [];
  const seen = new Set<string>();
  // primeiro a lista fixa, na ordem canônica (testes e log dependem dela)
  for (const k of PROPAGATED_PARAMS) {
    const v = src.get(k);
    if (v !== null) {
      seen.add(k);
      out.push([k, v]);
    }
  }
  // depois qualquer utm_* personalizado, na ordem em que veio
  for (const [rawK, v] of src) {
    const k = rawK.toLowerCase();
    if (seen.has(k) || !k.startsWith('utm_')) continue;
    seen.add(k);
    out.push([k, v]);
  }
  return out;
}

/**
 * Monta o destino do 302: preserva a query já presente em `go`, propaga os
 * parâmetros de campanha da requisição e fixa o rcid próprio.
 */
export function buildRecoveryUrl(
  go: string,
  incoming: string | URLSearchParams,
  rcid: string,
): string {
  const url = new URL(go);
  const src =
    typeof incoming === 'string'
      ? new URLSearchParams(incoming.startsWith('?') ? incoming.slice(1) : incoming)
      : incoming;
  for (const [k, v] of propagatedEntries(src)) {
    if (!url.searchParams.has(k)) url.searchParams.set(k, v);
  }
  // a recuperação também é um salto: quem chega nela já carrega a contagem. rcid continua sendo o ÚLTIMO parâmetro.
  url.searchParams.set(REDIRECT_MARK, String(hopsOf(src) + 1));
  url.searchParams.set('rcid', rcid);
  return url.toString();
}

/** Contador de saltos: `dvr=n` = quantos redirecionamentos do sistema esta visita já fez. Anti-laço. */
export const REDIRECT_MARK = 'dvr';
/** Com este número de saltos feitos, nenhuma regra REDIRECIONAR vale mais. */
export const MAX_HOPS = 2;

/** Saltos já feitos, lidos da query. Ausente, vazio ou não numérico = 0 (nunca lança). Negativo = 0. */
export function hopsOf(search: string | URLSearchParams): number {
  const src = typeof search === 'string' ? new URLSearchParams(search.startsWith('?') ? search.slice(1) : search) : search;
  const n = Number.parseInt(src.get(REDIRECT_MARK) ?? '', 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 99) : 0;
}

/**
 * Destino de uma regra REDIRECIONAR: o endereço da regra + parâmetros de campanha da requisição (os mesmos
 * que a recuperação propaga; o que já está no destino vence) + REDIRECT_MARK=1. Sem rcid: o destino pode ser
 * de terceiros. Só https; null se não for URL válida.
 */
export function buildRedirectUrl(target: string, incoming: string | URLSearchParams): string | null {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const src =
    typeof incoming === 'string'
      ? new URLSearchParams(incoming.startsWith('?') ? incoming.slice(1) : incoming)
      : incoming;
  for (const [k, v] of propagatedEntries(src)) {
    if (!url.searchParams.has(k)) url.searchParams.set(k, v);
  }
  url.searchParams.set(REDIRECT_MARK, String(hopsOf(src) + 1));
  return url.toString();
}

/**
 * Visão de teste do operador, só em host PRÓPRIO: `?__v=1` força a página completa, `?__v=2` força a REDUZIDA
 * (302 para a página segura; sem ela, completa). Ignora as regras, mas NÃO a segurança por score (vem antes). Qualquer outro valor não faz nada.
 * O edge remove `__v` antes de falar com a origem.
 */
export const PREVIEW_PARAM = '__v';

export function previewOf(search: string | URLSearchParams): 1 | 2 | null {
  const src = typeof search === 'string' ? new URLSearchParams(search.startsWith('?') ? search.slice(1) : search) : search;
  const v = src.get(PREVIEW_PARAM);
  return v === '1' ? 1 : v === '2' ? 2 : null;
}
