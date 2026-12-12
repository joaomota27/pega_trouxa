/**
 * Quem chegou por uma BIBLIOTECA DE ANÚNCIOS (Meta, Google, TikTok): em geral concorrente ou curioso olhando
 * o anúncio, não público da campanha. É uma heurística sobre dados da requisição, nunca uma prova.
 *
 * O que dá para saber (e o que não dá):
 * - Google e TikTok têm domínio próprio para a biblioteca: o host do Referer basta, e o navegador entrega o host.
 * - Meta usa o mesmo domínio do Facebook. Entre sites o navegador costuma mandar só a origem
 *   ("https://www.facebook.com/"), então o caminho /ads/library quase nunca chega. O que sobra:
 *   (1) o caminho, quando o navegador o entrega, e (2) macros do anúncio sem substituir na URL
 *   (`{{campaign.name}}`, `{{ad.id}}`…): quem clica na biblioteca recebe o link como foi configurado,
 *   sem o Meta trocar as macros. Anunciante que não usa macros não deixa o sinal (2).
 * Falso negativo é esperado. Falso positivo exigiria Referer do Facebook COM macro crua ou caminho da biblioteca.
 *
 * Só o campo `library` das regras usa isto. Crawlers e revisores das plataformas são tratados ANTES das regras
 * (allowlist de plataforma), então uma regra por biblioteca nunca altera o que o revisor do anúncio vê.
 */
export const AD_LIBRARIES = ['meta', 'google', 'tiktok'] as const;
export type AdLibrary = (typeof AD_LIBRARIES)[number];

const isFacebook = (h: string): boolean => h === 'facebook.com' || h.endsWith('.facebook.com') || h === 'fb.com' || h.endsWith('.fb.com');
// {{macro}} (cru ou codificado) e {macro}: o Meta troca `{{campaign.name}}` etc. quando o clique vem do anúncio
const RAW_MACRO = /\{\{[a-z_.]+\}\}|%7B%7B[a-z_.]+%7D%7D/i;

export function classifyAdLibrary(referer: string | undefined, search: string): AdLibrary | null {
  if (!referer) return null;
  let u: URL;
  try {
    u = new URL(referer);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host === 'adstransparency.google.com') return 'google';
  if (host === 'library.tiktok.com') return 'tiktok';
  if (host === 'ads.tiktok.com' && u.pathname.startsWith('/business/creativecenter')) return 'tiktok';
  if (isFacebook(host)) {
    if (u.pathname.toLowerCase().startsWith('/ads/library')) return 'meta';
    if (RAW_MACRO.test(search)) return 'meta';
  }
  return null;
}
