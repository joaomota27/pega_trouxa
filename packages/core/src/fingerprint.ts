import type { NormalizedClient } from './normalize';

/** cyrb53: hash não criptográfico, síncrono, seguro para edge. */
export function cyrb53(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

function expandV6(ip: string): string[] {
  const [head = '', tail = ''] = ip.split('::');
  const h = head === '' ? [] : head.split(':');
  const t = tail === '' ? [] : tail.split(':');
  const fill = ip.includes('::') ? Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0') : [];
  return [...h, ...fill, ...t];
}

/** IPv4 → /24, IPv6 → /48. */
export function ipPrefix(ip: string): string {
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(ip);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  const parts = expandV6(ip.toLowerCase());
  return `${parts.slice(0, 3).join(':')}::/48`;
}

/**
 * Fingerprint de SERVIDOR: IP/24 + UA normalizado + hints + idioma.
 * É a autoridade do ledger. Não confundir com o bucket de cliente (clone.ts).
 */
export function serverFingerprint(c: NormalizedClient, ip: string): string {
  const key = [
    ipPrefix(ip),
    c.family,
    c.major,
    c.platform,
    c.mobile ? 1 : 0,
    c.hints.present ? c.hints.platform : '-',
    c.lang,
  ].join('|');
  return cyrb53(key).toString(36) + cyrb53(key, 7).toString(36);
}

/** Bucket 0-99 estável por fingerprint. `epoch` permite o reset de buckets do painel. */
export function serverBucket(fp: string, epoch: number): number {
  return cyrb53(`${fp}:${epoch}`) % 100;
}
