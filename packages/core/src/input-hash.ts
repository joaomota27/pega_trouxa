import type { RequestInput } from './types';

/** JSON canônico: chaves ordenadas, undefined omitido. Base de hashes e de versões. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x)).join(',')}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * sha256 de todos os campos da entrada, em JSON canônico (chaves ordenadas).
 * Detecta edição do ip/headers/host no log. Não é MAC: quem recalcula o hash junto
 * com a adulteração passa; para isso seria preciso HMAC com segredo do edge.
 */
export function inputHash(input: RequestInput): Promise<string> {
  return sha256Hex(canonicalJson(input));
}
