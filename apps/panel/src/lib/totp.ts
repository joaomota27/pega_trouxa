import { createHmac, timingSafeEqual } from 'node:crypto';
import { randomBytes } from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('base32 inválido');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const generateTotpSecret = (): string => base32Encode(randomBytes(20));

export const STEP_SECONDS = 30;
export const stepAt = (ms: number): number => Math.floor(ms / 1000 / STEP_SECONDS);

/** RFC 6238 (HMAC-SHA1). */
export function totpAt(secretB32: string, step: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const off = (h[h.length - 1] ?? 0) & 15;
  const bin =
    (((h[off] ?? 0) & 0x7f) << 24) | (((h[off + 1] ?? 0) & 255) << 16) | (((h[off + 2] ?? 0) & 255) << 8) | ((h[off + 3] ?? 0) & 255);
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/**
 * Aceita o passo atual e um de tolerância para cada lado, mas só passo MAIOR que o último
 * já usado (replay). Devolve o passo aceito ou null.
 */
export function verifyTotp(secretB32: string, code: string, nowMs: number, lastStep: number | null): number | null {
  const clean = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const want = Buffer.from(clean);
  let hit: number | null = null;
  const cur = stepAt(nowMs);
  for (const step of [cur - 1, cur, cur + 1]) {
    const ok = timingSafeEqual(Buffer.from(totpAt(secretB32, step)), want);
    if (ok && (lastStep === null || step > lastStep)) hit = hit === null || step > hit ? step : hit;
  }
  return hit;
}

export const otpauthUri = (email: string, secret: string, issuer = 'Desvio'): string =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
