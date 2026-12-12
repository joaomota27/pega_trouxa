export const PROPAGATED_PARAMS = [
  'utm_source',
  'utm_campaign',
  'fbclid',
  'gclid',
  'ttclid',
] as const;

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
  for (const k of PROPAGATED_PARAMS) {
    const v = src.get(k);
    if (v !== null && !url.searchParams.has(k)) url.searchParams.set(k, v);
  }
  url.searchParams.set('rcid', rcid);
  return url.toString();
}

/** Marca que a requisição JÁ foi redirecionada por uma regra REDIRECIONAR: quem chega com ela não é redirecionado de novo (anti-laço). */
export const REDIRECT_MARK = 'dvr';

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
  for (const k of PROPAGATED_PARAMS) {
    const v = src.get(k);
    if (v !== null && !url.searchParams.has(k)) url.searchParams.set(k, v);
  }
  url.searchParams.set(REDIRECT_MARK, '1');
  return url.toString();
}
