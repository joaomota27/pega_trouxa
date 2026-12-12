import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decrypt, encrypt, hashPassword, normalizeRecoveryCode, randomRecoveryCode, verifyPassword,
} from '../src/lib/crypto';
import { base32Decode, base32Encode, otpauthUri, stepAt, totpAt, verifyTotp } from '../src/lib/totp';

describe('senha', () => {
  it('hash com sal, verificação e rejeição', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h).toMatch(/^scrypt\$15\$8\$1\$/);
    expect(await hashPassword('correct horse battery')).not.toBe(h); // sal diferente
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    expect(await verifyPassword('correct horse batterz', h)).toBe(false);
    expect(await verifyPassword('x', 'lixo')).toBe(false);
  }, 20_000);

  it('normaliza unicode (NFKC)', async () => {
    const h = await hashPassword('ｐａｓｓｗｏｒｄ-longa-1');
    expect(await verifyPassword('password-longa-1', h)).toBe(true);
  }, 20_000);
});

describe('cifra', () => {
  const key = randomBytes(32);
  it('ida e volta; adulteração e chave errada falham', () => {
    const c = encrypt('JBSWY3DPEHPK3PXP', key);
    expect(decrypt(c, key)).toBe('JBSWY3DPEHPK3PXP');
    expect(encrypt('JBSWY3DPEHPK3PXP', key)).not.toBe(c); // iv novo
    const parts = c.split('.');
    parts[3] = Buffer.from('xxxxxxxxxxxxxxxxxxxx').toString('base64url');
    expect(() => decrypt(parts.join('.'), key)).toThrow();
    expect(() => decrypt(c, randomBytes(32))).toThrow();
    expect(() => encrypt('x', randomBytes(16))).toThrow();
  });
});

describe('base32 e TOTP (RFC 6238)', () => {
  const SECRET = base32Encode(Buffer.from('12345678901234567890'));

  it('base32 ida e volta', () => {
    expect(SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(SECRET).toString()).toBe('12345678901234567890');
    for (const n of [1, 5, 10, 20, 33]) {
      const b = randomBytes(n);
      expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
    }
    expect(() => base32Decode('0189')).toThrow();
  });

  it('vetores oficiais (SHA-1, 8 dígitos e 6 dígitos)', () => {
    const vec: Array<[number, string]> = [
      [59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'],
      [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130'],
    ];
    for (const [t, code] of vec) {
      expect(totpAt(SECRET, stepAt(t * 1000), 8)).toBe(code);
      expect(totpAt(SECRET, stepAt(t * 1000))).toBe(code.slice(-6));
    }
  });

  it('janela de ±1 passo e nada além', () => {
    const now = 1_700_000_000_000;
    const s = stepAt(now);
    for (const d of [-1, 0, 1]) expect(verifyTotp(SECRET, totpAt(SECRET, s + d), now, null)).toBe(s + d);
    for (const d of [-2, 2]) expect(verifyTotp(SECRET, totpAt(SECRET, s + d), now, null)).toBeNull();
  });

  it('replay: passo igual ou menor que o último usado é recusado', () => {
    const now = 1_700_000_000_000;
    const s = stepAt(now);
    const code = totpAt(SECRET, s);
    expect(verifyTotp(SECRET, code, now, s - 1)).toBe(s);
    expect(verifyTotp(SECRET, code, now, s)).toBeNull();
    expect(verifyTotp(SECRET, totpAt(SECRET, s - 1), now, s)).toBeNull();
    expect(verifyTotp(SECRET, totpAt(SECRET, s + 1), now, s)).toBe(s + 1);
  });

  it('formato do código: só 6 dígitos; espaços toleram', () => {
    const now = 1_700_000_000_000;
    const code = totpAt(SECRET, stepAt(now));
    expect(verifyTotp(SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, now, null)).not.toBeNull();
    for (const bad of ['', '12345', '1234567', 'abcdef', '12345a']) expect(verifyTotp(SECRET, bad, now, null)).toBeNull();
  });

  it('URI otpauth', () => {
    expect(otpauthUri('a@b.com', 'ABC')).toBe(
      'otpauth://totp/Desvio:a%40b.com?secret=ABC&issuer=Desvio&algorithm=SHA1&digits=6&period=30',
    );
  });
});

describe('código de recuperação', () => {
  it('formato legível, normalização e unicidade', () => {
    const c = randomRecoveryCode();
    expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(normalizeRecoveryCode(` ${c.toUpperCase()} `)).toBe(c.replace('-', ''));
    expect(new Set(Array.from({ length: 200 }, randomRecoveryCode)).size).toBe(200);
  });
});
