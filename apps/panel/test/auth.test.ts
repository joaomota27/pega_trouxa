import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Sql } from '@desvio/db';
import {
  AuthError, beginEnrollment, completeMfa, confirmEnrollment, createUser, getSession, LOCK_MINUTES, logout,
  MAX_FAILURES, purgeExpiredSessions, SESSION_HOURS, startLogin,
} from '../src/lib/auth';
import { decrypt } from '../src/lib/crypto';
import { stepAt, totpAt } from '../src/lib/totp';
import { testDb } from './db';

const KEY = randomBytes(32);
const PW = 'uma senha bem longa 42';
const T0 = new Date('2026-12-11T12:00:00Z');
const plus = (d: Date, min: number) => new Date(d.getTime() + min * 60_000);

let q: Sql;
beforeEach(async () => {
  q = await testDb();
});

/** Usuário com 2FA ligado e sessão completa; devolve segredo e códigos. */
async function enrolled(email = 'a@x.com') {
  await createUser(q, { email, password: PW, role: 'admin' });
  const l = await startLogin(q, email, PW, T0);
  if (!l.ok) throw new Error('login');
  const { secret } = await beginEnrollment(q, l.token, KEY, T0);
  const codes = await confirmEnrollment(q, l.token, totpAt(secret, stepAt(T0.getTime())), KEY, T0);
  return { secret, codes: codes!, token: l.token };
}

describe('createUser', () => {
  it('senha curta, e-mail ruim e duplicado (sem diferenciar caixa)', async () => {
    await expect(createUser(q, { email: 'a@x.com', password: 'curta', role: 'admin' })).rejects.toMatchObject({ code: 'weak_password' });
    await expect(createUser(q, { email: 'sem-arroba', password: PW, role: 'admin' })).rejects.toBeInstanceOf(AuthError);
    await createUser(q, { email: 'a@x.com', password: PW, role: 'admin' });
    await expect(createUser(q, { email: 'A@X.com', password: PW, role: 'viewer' })).rejects.toMatchObject({ code: 'exists' });
    const [u] = await q.query<{ password_hash: string }>('select password_hash from users');
    expect(u?.password_hash).not.toContain(PW);
  }, 20_000);
});

describe('login, passo 1', () => {
  it('senha certa abre sessão PENDENTE: sem MFA ela não vale como logada', async () => {
    await createUser(q, { email: 'a@x.com', password: PW, role: 'admin' });
    const r = await startLogin(q, ' A@x.com ', PW, T0);
    expect(r).toMatchObject({ ok: true, next: 'enroll' });
    if (!r.ok) return;
    expect(await getSession(q, r.token, T0)).toMatchObject({ mfaVerified: false });
    expect(await getSession(q, r.token, plus(T0, 11))).toBeNull(); // expira em 10 min
    const [row] = await q.query<{ id: string }>('select id from sessions');
    expect(row?.id).not.toBe(r.token); // só o hash vai ao banco
  }, 30_000);

  it('e-mail inexistente, senha errada e conta desabilitada: a mesma resposta', async () => {
    await createUser(q, { email: 'a@x.com', password: PW, role: 'admin' });
    expect(await startLogin(q, 'nao@x.com', PW, T0)).toEqual({ ok: false, reason: 'invalid' });
    expect(await startLogin(q, 'a@x.com', 'errada errada errada', T0)).toEqual({ ok: false, reason: 'invalid' });
    await q.query('update users set disabled = true');
    expect(await startLogin(q, 'a@x.com', PW, T0)).toEqual({ ok: false, reason: 'invalid' });
  }, 30_000);

  it('5 falhas bloqueiam por 15 min, até com a senha certa; depois libera', async () => {
    await createUser(q, { email: 'a@x.com', password: PW, role: 'admin' });
    for (let i = 0; i < MAX_FAILURES; i++) expect((await startLogin(q, 'a@x.com', 'errada errada errada', T0))).toMatchObject({ ok: false });
    expect(await startLogin(q, 'a@x.com', PW, plus(T0, 1))).toEqual({ ok: false, reason: 'locked' });
    expect(await startLogin(q, 'a@x.com', PW, plus(T0, LOCK_MINUTES - 1))).toEqual({ ok: false, reason: 'locked' });
    expect(await startLogin(q, 'a@x.com', PW, plus(T0, LOCK_MINUTES + 1))).toMatchObject({ ok: true });
  }, 60_000);
});

describe('2FA', () => {
  it('inscrição: segredo cifrado no banco, confirma com código, devolve 8 códigos de recuperação', async () => {
    const { secret, codes } = await enrolled();
    expect(codes).toHaveLength(8);
    const [u] = await q.query<{ totp_secret: string; totp_enabled: boolean }>('select totp_secret, totp_enabled from users');
    expect(u?.totp_enabled).toBe(true);
    expect(u?.totp_secret).not.toContain(secret);
    expect(decrypt(u!.totp_secret, KEY)).toBe(secret);
    const stored = await q.query<{ code_hash: string }>('select code_hash from recovery_codes');
    expect(stored).toHaveLength(8);
    expect(stored.every((r) => !codes.includes(r.code_hash))).toBe(true); // hash, não o código
  }, 30_000);

  it('confirmar com código errado não liga o 2FA e conta falha', async () => {
    await createUser(q, { email: 'a@x.com', password: PW, role: 'admin' });
    const l = await startLogin(q, 'a@x.com', PW, T0);
    if (!l.ok) throw new Error('login');
    await beginEnrollment(q, l.token, KEY, T0);
    expect(await confirmEnrollment(q, l.token, '000000', KEY, T0)).toBeNull();
    const [u] = await q.query<{ totp_enabled: boolean; failed_logins: number }>('select totp_enabled, failed_logins from users');
    expect(u).toMatchObject({ totp_enabled: false, failed_logins: 1 });
    expect(await getSession(q, l.token, T0)).toMatchObject({ mfaVerified: false });
  }, 30_000);

  it('novo login pede TOTP; código certo promove a sessão para 12 h', async () => {
    const { secret } = await enrolled();
    const t1 = plus(T0, 5);
    const l = await startLogin(q, 'a@x.com', PW, t1);
    expect(l).toMatchObject({ ok: true, next: 'totp' });
    if (!l.ok) return;
    expect(await getSession(q, l.token, t1)).toMatchObject({ mfaVerified: false });
    expect(await completeMfa(q, l.token, totpAt(secret, stepAt(t1.getTime())), KEY, t1)).toBe(true);
    expect(await getSession(q, l.token, t1)).toMatchObject({ mfaVerified: true, user: { email: 'a@x.com', role: 'admin' } });
    expect(await getSession(q, l.token, plus(t1, SESSION_HOURS * 60 - 1))).not.toBeNull();
    expect(await getSession(q, l.token, plus(t1, SESSION_HOURS * 60 + 1))).toBeNull();
  }, 30_000);

  it('o mesmo código TOTP não vale duas vezes (replay)', async () => {
    const { secret } = await enrolled();
    const t1 = plus(T0, 5);
    const code = totpAt(secret, stepAt(t1.getTime()));
    const a = await startLogin(q, 'a@x.com', PW, t1);
    const b = await startLogin(q, 'a@x.com', PW, t1);
    if (!a.ok || !b.ok) throw new Error('login');
    expect(await completeMfa(q, a.token, code, KEY, t1)).toBe(true);
    expect(await completeMfa(q, b.token, code, KEY, t1)).toBe(false);
  }, 30_000);

  it('o código usado na inscrição também não vale no login seguinte', async () => {
    const { secret } = await enrolled();
    const l = await startLogin(q, 'a@x.com', PW, T0);
    if (!l.ok) throw new Error('login');
    expect(await completeMfa(q, l.token, totpAt(secret, stepAt(T0.getTime())), KEY, T0)).toBe(false);
  }, 30_000);

  it('código de recuperação: uso único, aceita maiúscula e traço', async () => {
    const { codes } = await enrolled();
    const t1 = plus(T0, 5);
    const a = await startLogin(q, 'a@x.com', PW, t1);
    if (!a.ok) throw new Error('login');
    expect(await completeMfa(q, a.token, codes[0]!.toUpperCase(), KEY, t1)).toBe(true);
    const b = await startLogin(q, 'a@x.com', PW, t1);
    if (!b.ok) throw new Error('login');
    expect(await completeMfa(q, b.token, codes[0]!, KEY, t1)).toBe(false);
    expect(await completeMfa(q, b.token, codes[1]!.replace('-', ' '), KEY, t1)).toBe(true);
  }, 30_000);

  it('errar o código de MFA 5 vezes bloqueia a conta', async () => {
    await enrolled();
    const t1 = plus(T0, 5);
    const l = await startLogin(q, 'a@x.com', PW, t1);
    if (!l.ok) throw new Error('login');
    for (let i = 0; i < MAX_FAILURES; i++) expect(await completeMfa(q, l.token, '000000', KEY, t1)).toBe(false);
    await expect(completeMfa(q, l.token, '000000', KEY, t1)).rejects.toMatchObject({ code: 'bad_state' });
    expect(await startLogin(q, 'a@x.com', PW, plus(t1, 1))).toEqual({ ok: false, reason: 'locked' });
  }, 30_000);

  it('sessão completa não completa MFA de novo; token inventado não vale', async () => {
    const { token } = await enrolled();
    await expect(completeMfa(q, token, '123456', KEY, T0)).rejects.toMatchObject({ code: 'no_session' });
    expect(await getSession(q, 'inventado', T0)).toBeNull();
    expect(await getSession(q, undefined, T0)).toBeNull();
  }, 30_000);
});

describe('sessão', () => {
  it('logout apaga; usuário desabilitado perde a sessão na hora; expiradas são limpas', async () => {
    const { token } = await enrolled();
    expect(await getSession(q, token, T0)).not.toBeNull();
    await q.query('update users set disabled = true');
    expect(await getSession(q, token, T0)).toBeNull();
    await q.query('update users set disabled = false');
    await logout(q, token);
    expect(await getSession(q, token, T0)).toBeNull();
    const l = await startLogin(q, 'a@x.com', PW, T0);
    expect(l.ok).toBe(true);
    expect(await purgeExpiredSessions(q, plus(T0, 60))).toBe(1);
  }, 30_000);
});
