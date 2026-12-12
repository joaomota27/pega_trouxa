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
