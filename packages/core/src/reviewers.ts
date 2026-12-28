/**
 * Revisor de plataforma. É a inversão do allowlist antigo: aqui quem identifica revisor manda para a
 * PÁGINA SEGURA, porque é ele que não pode ver a oferta.
 *
 * ARMADILHA: ASN sozinho NÃO decide. AS32934 é a Meta inteira, e isso inclui todo mundo navegando
 * dentro do Instagram e do Facebook in-app. Se ASN sozinho mandasse para a safe, você mandaria
 * comprador real embora. ASN só vale junto de referer de biblioteca (é o revisor abrindo o anúncio
 * de dentro da central de transparência).
 */
export const REVIEWER_UA: readonly RegExp[] = Object.freeze([
  /facebookexternalhit/i,
  /facebot/i,
  /meta-externalagent/i,
  /facebookcatalog/i,
  /adsbot-google/i,
  /mediapartners-google/i,
  /googlebot/i,
  /google-inspectiontool/i,
  /bingbot/i,
  /adidxbot/i,
  /tiktokspider/i,
  // ByteDance: pode ser o revisor do TikTok. Fica aqui, nunca na lista de bot genérico.
  /bytespider/i,
  /kwai|kuaishou/i,
]);

/** Meta (AS32934) e Google (AS15169): só como corroboração do referer. */
export const PLATFORM_ASNS: readonly number[] = Object.freeze([32934, 15169]);

export function isReviewerUa(ua: string): boolean {
  return REVIEWER_UA.some((re) => re.test(ua));
}

/** Host do referer é de biblioteca de anúncio (central de transparência do Google, biblioteca do TikTok, Meta). */
export function isAdLibraryReferer(referer: string | undefined): boolean {
  if (!referer) return false;
  let host: string;
  try {
    host = new URL(referer).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === 'facebook.com' || host.endsWith('.facebook.com')) return true;
  if (host === 'adstransparency.google.com') return true;
  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) return true;
  return false;
}

export interface ReviewerHit {
  hit: boolean;
  rule: string | null;
}

/**
 * `refererOnly` = true quando o referer de biblioteca chegou SEM UA de revisor e SEM ASN de
 * plataforma. Serve para o filtro opcional "clique vindo de biblioteca", que é mais agressivo
 * (pega o espião humano abrindo o anúncio na central de transparência).
 */
export function checkReviewer(ua: string, referer: string | undefined, asn: number | undefined): ReviewerHit {
  if (isReviewerUa(ua)) return { hit: true, rule: 'reviewer_ua' };
  const lib = isAdLibraryReferer(referer);
  const platformAsn = asn !== undefined && PLATFORM_ASNS.includes(asn);
  if (lib && platformAsn) return { hit: true, rule: 'reviewer_referer' };
  return { hit: false, rule: null };
}