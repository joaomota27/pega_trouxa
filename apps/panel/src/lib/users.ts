import { recordAudit, type Actor, type Sql } from '@desvio/db';
import { hashPassword, randomToken, verifyPassword } from './crypto';
import { createUser, MIN_PASSWORD } from './auth';

export class UserError extends Error {
  constructor(
    readonly code: 'not_found' | 'self' | 'last_admin' | 'bad_password' | 'weak_password' | 'same_password',
    message: string,
  ) {
    super(message);
    this.name = 'UserError';
  }
}

export interface UserRow {
  id: string;
  email: string;
  role: 'admin' | 'viewer';
  totp_enabled: boolean;
  disabled: boolean;
  locked_until: Date | null;
  must_change_password: boolean;
  created_at: Date;
}

export const listUsers = (q: Sql): Promise<UserRow[]> =>
  q.query<UserRow>('select id, email, role, totp_enabled, disabled, locked_until, must_change_password, created_at from users order by lower(email)');

const tempPassword = (): string => randomToken(14); // ~19 caracteres, bem acima do mínimo

async function target(q: Sql, id: string): Promise<UserRow> {
  const [u] = await q.query<UserRow>('select id, email, role, totp_enabled, disabled, locked_until, must_change_password, created_at from users where id = $1', [id]);
  if (!u) throw new UserError('not_found', 'usuário não encontrado');
  return u;
}

/** Garante que sobra outro administrador ATIVO além de `id`. */
async function assertOtherAdmin(q: Sql, id: string): Promise<void> {
  const [r] = await q.query<{ n: number }>(`select count(*)::int as n from users where role = 'admin' and not disabled and id <> $1`, [id]);
  if (!r || r.n < 1) throw new UserError('last_admin', 'este é o último administrador ativo: crie outro antes');
}

/** Cria o usuário com senha temporária (mostrada UMA vez). O 2FA é ativado no primeiro login. */
export function adminCreateUser(q: Sql, actor: Actor, u: { email: string; role: 'admin' | 'viewer' }): Promise<{ user: UserRow; tempPassword: string }> {
  return q.tx(async (t) => {
    const temp = tempPassword();
    const created = await createUser(t, { email: u.email, password: temp, role: u.role });
    await t.query('update users set must_change_password = true where id = $1', [created.id]);
    await recordAudit(t, { actor, entity: 'user', entityId: created.email, action: 'create', before: null, after: { email: created.email, role: u.role } });
    return { user: await target(t, created.id), tempPassword: temp };
  });
}

export function setUserRole(q: Sql, actor: Actor, id: string, role: 'admin' | 'viewer'): Promise<void> {
  return q.tx(async (t) => {
    const u = await target(t, id);
    if (u.id === actor.id) throw new UserError('self', 'não altere o seu próprio papel');
    if (u.role === role) return;
    if (u.role === 'admin' && !u.disabled) await assertOtherAdmin(t, id);
    await t.query('update users set role = $2 where id = $1', [id, role]);
    await recordAudit(t, { actor, entity: 'user', entityId: u.email, action: 'update', before: { role: u.role }, after: { role } });
  });
}

/** Desativar derruba as sessões abertas na hora. */
export function setUserDisabled(q: Sql, actor: Actor, id: string, disabled: boolean): Promise<void> {
  return q.tx(async (t) => {
    const u = await target(t, id);
    if (u.id === actor.id) throw new UserError('self', 'não desative a sua própria conta');
    if (u.disabled === disabled) return;
    if (disabled && u.role === 'admin') await assertOtherAdmin(t, id);
    await t.query('update users set disabled = $2 where id = $1', [id, disabled]);
    if (disabled) await t.query('delete from sessions where user_id = $1', [id]);
    await recordAudit(t, { actor, entity: 'user', entityId: u.email, action: 'update', before: { disabled: u.disabled }, after: { disabled } });
  });
}

/** Perdeu o celular: remove o 2FA e os códigos de recuperação; no próximo login a pessoa reinscreve. */
export function resetUserTotp(q: Sql, actor: Actor, id: string): Promise<void> {
  return q.tx(async (t) => {
    const u = await target(t, id);
    if (u.id === actor.id) throw new UserError('self', 'para a sua própria conta use a página Conta');
    await t.query(
      'update users set totp_secret = null, totp_enabled = false, totp_last_step = null, failed_logins = 0, locked_until = null where id = $1',
      [id],
    );
    await t.query('delete from recovery_codes where user_id = $1', [id]);
    await t.query('delete from sessions where user_id = $1', [id]);
    await recordAudit(t, { actor, entity: 'user', entityId: u.email, action: 'update', before: { twoFactor: u.totp_enabled ? 'ativo' : 'inativo' }, after: { twoFactor: 'resetado' } });
  });
}

/** Nova senha temporária (mostrada UMA vez); troca obrigatória no próximo acesso; derruba sessões. */
export function resetUserPassword(q: Sql, actor: Actor, id: string): Promise<string> {
  return q.tx(async (t) => {
    const u = await target(t, id);
    if (u.id === actor.id) throw new UserError('self', 'para a sua própria conta use a página Conta');
    const temp = tempPassword();
    await t.query('update users set password_hash = $2, must_change_password = true, failed_logins = 0, locked_until = null where id = $1', [id, await hashPassword(temp)]);
    await t.query('delete from sessions where user_id = $1', [id]);
    await recordAudit(t, { actor, entity: 'user', entityId: u.email, action: 'update', before: {}, after: { passwordReset: true } });
    return temp;
  });
}

export function unlockUser(q: Sql, actor: Actor, id: string): Promise<void> {
  return q.tx(async (t) => {
    const u = await target(t, id);
    await t.query('update users set failed_logins = 0, locked_until = null where id = $1', [id]);
    await recordAudit(t, { actor, entity: 'user', entityId: u.email, action: 'update', before: { locked: u.locked_until !== null }, after: { locked: false } });
  });
}

/** Troca da própria senha. Exige a atual; derruba as OUTRAS sessões e mantém a de quem trocou. */
export async function changePassword(q: Sql, userId: string, keepSessionId: string, current: string, next: string): Promise<void> {
  if (next.length < MIN_PASSWORD) throw new UserError('weak_password', `a nova senha precisa de ${MIN_PASSWORD}+ caracteres`);
  return q.tx(async (t) => {
    const [u] = await t.query<{ email: string; password_hash: string }>('select email, password_hash from users where id = $1', [userId]);
    if (!u) throw new UserError('not_found', 'usuário não encontrado');
    if (!(await verifyPassword(current, u.password_hash))) throw new UserError('bad_password', 'senha atual incorreta');
    if (current === next) throw new UserError('same_password', 'a nova senha não pode ser igual à atual');
    await t.query('update users set password_hash = $2, must_change_password = false where id = $1', [userId, await hashPassword(next)]);
    await t.query('delete from sessions where user_id = $1 and id <> $2', [userId, keepSessionId]);
    await recordAudit(t, { actor: { id: userId, label: u.email }, entity: 'user', entityId: u.email, action: 'update', before: {}, after: { passwordChanged: true } });
  });
}
