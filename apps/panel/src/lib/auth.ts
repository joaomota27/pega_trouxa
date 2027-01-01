import type { Sql } from '@desvio/db';
import {
  DUMMY_HASH, decrypt, encrypt, hashPassword, normalizeRecoveryCode, randomRecoveryCode, randomToken, sha256Hex, verifyPassword,
} from './crypto';
import { generateTotpSecret, otpauthUri, stepAt, verifyTotp } from './totp';

export const MAX_FAILURES = 5;
export const LOCK_MINUTES = 15;
export const PENDING_MINUTES = 10;
export const SESSION_HOURS = 12;
export const MIN_PASSWORD = 12;
const RECOVERY_COUNT = 8;

export interface SessionUser {
  id: string;
  email: string;
  role: 'admin' | 'viewer';
  /** senha temporária: só a página de conta é liberada até trocar */
  mustChangePassword: boolean;
}
export interface ActiveSession {
  user: SessionUser;
  mfaVerified: boolean;
}

export class AuthError extends Error {
  constructor(
    readonly code: 'weak_password' | 'exists' | 'no_session' | 'bad_state',
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

const addMs = (d: Date, ms: number): Date => new Date(d.getTime() + ms);

export async function createUser(
  q: Sql,
  u: { email: string; password: string; role: 'admin' | 'viewer' },
): Promise<SessionUser> {
  const email = u.email.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AuthError('bad_state', 'e-mail inválido');
  if (u.password.length < MIN_PASSWORD) throw new AuthError('weak_password', `senha precisa de ${MIN_PASSWORD}+ caracteres`);
  const [dup] = await q.query('select 1 from users where lower(email) = lower($1)', [email]);
  if (dup) throw new AuthError('exists', 'e-mail já cadastrado');
  const [row] = await q.query<SessionUser>(
    'insert into users (email, password_hash, role, account_id) values ($1, $2, $3, (select id from accounts order by created_at limit 1)) returning id, email, role, must_change_password as "mustChangePassword"',
    [email, await hashPassword(u.password), u.role],
  );
  if (!row) throw new Error('insert sem retorno');
  return row;
}

interface UserRow {
  id: string;
  email: string;
  role: 'admin' | 'viewer';
  password_hash: string;
  totp_secret: string | null;
  totp_enabled: boolean;
  disabled: boolean;
  failed_logins: number;
  locked_until: Date | null;
  totp_last_step: string | number | null;
}

const isLocked = (u: Pick<UserRow, 'locked_until'>, now: Date): boolean => u.locked_until !== null && u.locked_until > now;

/** Conta uma falha; na quinta bloqueia por 15 min e zera o contador. */
async function registerFailure(q: Sql, userId: string, now: Date): Promise<void> {
  await q.query(
    `update users set
       failed_logins = case when failed_logins + 1 >= $2 then 0 else failed_logins + 1 end,
       locked_until  = case when failed_logins + 1 >= $2 then $3::timestamptz else locked_until end
     where id = $1`,
    [userId, MAX_FAILURES, addMs(now, LOCK_MINUTES * 60_000).toISOString()],
  );
}

export type LoginResult =
  | { ok: false; reason: 'invalid' | 'locked' }
  | { ok: true; token: string; next: 'totp' | 'enroll' };

/**
 * Passo 1: senha. Cria uma sessão PENDENTE (sem MFA, 10 min). Mesma resposta e mesmo custo
 * para e-mail inexistente, senha errada e conta desabilitada; bloqueio é informado.
 */
export async function startLogin(q: Sql, email: string, password: string, now = new Date()): Promise<LoginResult> {
  const [u] = await q.query<UserRow>('select * from users where lower(email) = lower($1)', [email.trim()]);
  const passwordOk = await verifyPassword(password, u?.password_hash ?? DUMMY_HASH);
  if (!u || u.disabled) return { ok: false, reason: 'invalid' };
  if (isLocked(u, now)) return { ok: false, reason: 'locked' };
  if (!passwordOk) {
    await registerFailure(q, u.id, now);
    return { ok: false, reason: 'invalid' };
  }
  const token = randomToken();
  await q.query('insert into sessions (id, user_id, mfa_verified, expires_at) values ($1, $2, false, $3::timestamptz)', [
    sha256Hex(token),
    u.id,
    addMs(now, PENDING_MINUTES * 60_000).toISOString(),
  ]);
  return { ok: true, token, next: u.totp_enabled ? 'totp' : 'enroll' };
}

export async function getSession(q: Sql, token: string | undefined, now = new Date()): Promise<ActiveSession | null> {
  if (!token) return null;
  const [r] = await q.query<Omit<SessionUser, 'mustChangePassword'> & { mfa_verified: boolean; disabled: boolean; must_change_password: boolean }>(
    `select u.id, u.email, u.role, u.disabled, u.must_change_password, s.mfa_verified
       from sessions s join users u on u.id = s.user_id
      where s.id = $1 and s.expires_at > $2::timestamptz`,
    [sha256Hex(token), now.toISOString()],
  );
  if (!r || r.disabled) return null;
  return { user: { id: r.id, email: r.email, role: r.role, mustChangePassword: r.must_change_password }, mfaVerified: r.mfa_verified };
}

async function pendingUser(q: Sql, token: string, now: Date): Promise<UserRow> {
  const s = await getSession(q, token, now);
  if (!s || s.mfaVerified) throw new AuthError('no_session', 'sessão expirada: entre de novo');
  const [u] = await q.query<UserRow>('select * from users where id = $1', [s.user.id]);
  if (!u) throw new AuthError('no_session', 'usuário ausente');
  if (isLocked(u, now)) throw new AuthError('bad_state', 'conta bloqueada por tentativas; tente mais tarde');
  return u;
}

async function promote(q: Sql, token: string, userId: string, now: Date): Promise<void> {
  await q.query('update sessions set mfa_verified = true, expires_at = $2::timestamptz where id = $1', [
    sha256Hex(token),
    addMs(now, SESSION_HOURS * 3_600_000).toISOString(),
  ]);
  await q.query('update users set failed_logins = 0, locked_until = null where id = $1', [userId]);
}

/** Passo 2 (quem já tem 2FA): código TOTP ou código de recuperação (uso único). */
export async function completeMfa(q: Sql, token: string, input: string, key: Buffer, now = new Date()): Promise<boolean> {
  const u = await pendingUser(q, token, now);
  if (!u.totp_enabled || !u.totp_secret) throw new AuthError('bad_state', '2FA não configurado');
  const secret = decrypt(u.totp_secret, key);
  const last = u.totp_last_step === null ? null : Number(u.totp_last_step);

  const step = verifyTotp(secret, input, now.getTime(), last);
  if (step !== null) {
    // `totp_last_step < $2` na própria UPDATE: duas requisições com o mesmo código não passam as duas
    const upd = await q.query('update users set totp_last_step = $2 where id = $1 and (totp_last_step is null or totp_last_step < $2) returning 1', [u.id, step]);
    if (upd.length === 1) {
      await promote(q, token, u.id, now);
      return true;
    }
  } else if (/^[a-z0-9-\s]{10,12}$/i.test(input.trim()) && !/^\d{6}$/.test(input.trim())) {
    const used = await q.query(
      `update recovery_codes set used_at = $3::timestamptz where user_id = $1 and code_hash = $2 and used_at is null returning 1`,
      [u.id, sha256Hex(normalizeRecoveryCode(input)), now.toISOString()],
    );
    if (used.length === 1) {
      await promote(q, token, u.id, now);
      return true;
    }
  }
  await registerFailure(q, u.id, now);
  return false;
}

/** Inscrição no 2FA: gera o segredo (cifrado, ainda desligado) e devolve o que o usuário escaneia. */
export async function beginEnrollment(q: Sql, token: string, key: Buffer, now = new Date()): Promise<{ secret: string; uri: string }> {
  const u = await pendingUser(q, token, now);
  if (u.totp_enabled) throw new AuthError('bad_state', '2FA já configurado');
  const secret = generateTotpSecret();
  await q.query('update users set totp_secret = $2, totp_enabled = false, totp_last_step = null where id = $1', [u.id, encrypt(secret, key)]);
  return { secret, uri: otpauthUri(u.email, secret) };
}

/**
 * Mostra a inscrição em andamento sem trocar o segredo a cada refresh da página:
 * reaproveita o segredo pendente; só gera outro se ainda não existir.
 */
export async function getEnrollment(q: Sql, token: string, key: Buffer, now = new Date()): Promise<{ secret: string; uri: string; email: string } | null> {
  const u = await pendingUser(q, token, now);
  if (u.totp_enabled) return null;
  if (u.totp_secret) {
    const secret = decrypt(u.totp_secret, key);
    return { secret, uri: otpauthUri(u.email, secret), email: u.email };
  }
  const e = await beginEnrollment(q, token, key, now);
  return { ...e, email: u.email };
}

/** Confirma com o primeiro código, liga o 2FA e devolve os códigos de recuperação UMA vez. */
export async function confirmEnrollment(q: Sql, token: string, code: string, key: Buffer, now = new Date()): Promise<string[] | null> {
  const u = await pendingUser(q, token, now);
  if (u.totp_enabled || !u.totp_secret) throw new AuthError('bad_state', 'inscrição não iniciada');
  const step = verifyTotp(decrypt(u.totp_secret, key), code, now.getTime(), null);
  if (step === null) {
    await registerFailure(q, u.id, now);
    return null;
  }
  const codes = Array.from({ length: RECOVERY_COUNT }, randomRecoveryCode);
  await q.tx(async (t) => {
    await t.query('update users set totp_enabled = true, totp_last_step = $2 where id = $1', [u.id, step]);
    await t.query('delete from recovery_codes where user_id = $1', [u.id]);
    for (const c of codes) {
      await t.query('insert into recovery_codes (user_id, code_hash) values ($1, $2)', [u.id, sha256Hex(normalizeRecoveryCode(c))]);
    }
  });
  await promote(q, token, u.id, now);
  return codes;
}

export async function logout(q: Sql, token: string | undefined): Promise<void> {
  if (token) await q.query('delete from sessions where id = $1', [sha256Hex(token)]);
}

export async function purgeExpiredSessions(q: Sql, now = new Date()): Promise<number> {
  return (await q.query('delete from sessions where expires_at < $1::timestamptz returning 1', [now.toISOString()])).length;
}

export const currentStep = stepAt;
