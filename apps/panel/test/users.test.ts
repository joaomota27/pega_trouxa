import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { listAudit, type Actor, type Sql } from '@desvio/db';
import { completeMfa, confirmEnrollment, beginEnrollment, getSession, startLogin } from '../src/lib/auth';
import { sha256Hex } from '../src/lib/crypto';
import { stepAt, totpAt } from '../src/lib/totp';
import { adminCreateUser, changePassword, listUsers, resetUserPassword, resetUserTotp, setUserDisabled, setUserRole, unlockUser, UserError } from '../src/lib/users';
import { testDb } from './db';

const KEY = randomBytes(32);
const T0 = new Date('2026-12-11T12:00:00Z');
let q: Sql;
let boss: { id: string; actor: Actor };

async function seedAdmin(email: string): Promise<{ id: string; actor: Actor }> {
  const [u] = await q.query<{ id: string }>(`insert into users (email, password_hash, role, account_id) values ($1, 'x', 'admin', (select id from accounts order by created_at limit 1)) returning id`, [email]);
  return { id: u!.id, actor: { id: u!.id, label: email } };
}

beforeEach(async () => {
  q = await testDb();
  boss = await seedAdmin('chefe@x.com');
});

describe('criar usuário', () => {
  it('senha temporária que funciona, troca obrigatória, e o segredo não vai ao banco nem à auditoria', async () => {
    const { user, tempPassword } = await adminCreateUser(q, boss.actor, { email: 'ana@x.com', role: 'viewer' });
    expect(tempPassword.length).toBeGreaterThanOrEqual(12);
    expect(user).toMatchObject({ email: 'ana@x.com', role: 'viewer', must_change_password: true });
    expect(await startLogin(q, 'ana@x.com', tempPassword, T0)).toMatchObject({ ok: true, next: 'enroll' });
    const [row] = await q.query<{ password_hash: string }>(`select password_hash from users where email = 'ana@x.com'`);
    expect(row?.password_hash).not.toContain(tempPassword);
    const audit = JSON.stringify(await listAudit(q));
    expect(audit).not.toContain(tempPassword);
    expect((await listAudit(q, { entity: 'user' }))[0]).toMatchObject({ action: 'create', actor_label: 'chefe@x.com', entity_id: 'ana@x.com', after: { email: 'ana@x.com', role: 'viewer' } });
  }, 30_000);

  it('e-mail repetido e inválido são recusados', async () => {
    await adminCreateUser(q, boss.actor, { email: 'ana@x.com', role: 'viewer' });
    await expect(adminCreateUser(q, boss.actor, { email: 'ANA@x.com', role: 'viewer' })).rejects.toMatchObject({ code: 'exists' });
    await expect(adminCreateUser(q, boss.actor, { email: 'sem-arroba', role: 'viewer' })).rejects.toThrow();
  }, 30_000);
});

describe('último administrador e a própria conta', () => {
  it('não se rebaixa nem se desativa o único admin ativo; com outro admin pode', async () => {
    const other = await seedAdmin('outro@x.com');
    // o chefe tenta mexer no outro: ok porque o chefe continua admin ativo
    await setUserRole(q, boss.actor, other.id, 'viewer');
    await setUserRole(q, boss.actor, other.id, 'admin');
    await setUserDisabled(q, boss.actor, other.id, true);
    // agora o chefe é o único admin ativo: o "outro" (desativado) tenta reativar o chefe? não: ações sobre o último admin
    const third = await seedAdmin('terceiro@x.com');
    await setUserDisabled(q, boss.actor, third.id, true); // há o chefe + (other desativado) → ok
    await expect(setUserDisabled(q, third.actor, boss.id, true)).rejects.toMatchObject({ code: 'last_admin' });
    await expect(setUserRole(q, third.actor, boss.id, 'viewer')).rejects.toMatchObject({ code: 'last_admin' });
    expect((await listUsers(q)).filter((u) => u.role === 'admin' && !u.disabled)).toHaveLength(1);
  });

  it('ninguém altera o próprio papel, desativa ou reseta a si mesmo', async () => {
    await seedAdmin('outro@x.com');
    for (const run of [
      () => setUserRole(q, boss.actor, boss.id, 'viewer'),
      () => setUserDisabled(q, boss.actor, boss.id, true),
      () => resetUserTotp(q, boss.actor, boss.id),
      () => resetUserPassword(q, boss.actor, boss.id),
    ]) {
      await expect(run()).rejects.toMatchObject({ code: 'self' });
    }
  });

  it('usuário inexistente', async () => {
    await expect(setUserRole(q, boss.actor, '00000000-0000-0000-0000-000000000000', 'viewer')).rejects.toBeInstanceOf(UserError);
  });
});

describe('sessões e 2FA', () => {
  async function enrolledSession(email: string, password: string) {
    const l = await startLogin(q, email, password, T0);
    if (!l.ok) throw new Error('login');
    const { secret } = await beginEnrollment(q, l.token, KEY, T0);
    const codes = await confirmEnrollment(q, l.token, totpAt(secret, stepAt(T0.getTime())), KEY, T0);
    return { token: l.token, secret, codes: codes! };
  }

  it('desativar encerra as sessões na hora; reativar não as ressuscita', async () => {
    const { user, tempPassword } = await adminCreateUser(q, boss.actor, { email: 'ana@x.com', role: 'viewer' });
    const s = await enrolledSession('ana@x.com', tempPassword);
    expect(await getSession(q, s.token, T0)).toMatchObject({ mfaVerified: true });
    await setUserDisabled(q, boss.actor, user.id, true);
    expect(await getSession(q, s.token, T0)).toBeNull();
    await setUserDisabled(q, boss.actor, user.id, false);
    expect(await getSession(q, s.token, T0)).toBeNull();
    expect(await startLogin(q, 'ana@x.com', tempPassword, T0)).toMatchObject({ ok: true });
  }, 40_000);

  it('resetar 2FA: apaga segredo e códigos de recuperação, derruba sessões e exige nova inscrição', async () => {
    const { user, tempPassword } = await adminCreateUser(q, boss.actor, { email: 'ana@x.com', role: 'viewer' });
    const s = await enrolledSession('ana@x.com', tempPassword);
    const t1 = new Date(T0.getTime() + 600_000);
    await resetUserTotp(q, boss.actor, user.id);
    const [u] = await q.query<{ totp_enabled: boolean; totp_secret: string | null }>(`select totp_enabled, totp_secret from users where id = $1`, [user.id]);
    expect(u).toEqual({ totp_enabled: false, totp_secret: null });
    expect(await q.query('select 1 from recovery_codes where user_id = $1', [user.id])).toHaveLength(0);
    expect(await getSession(q, s.token, t1)).toBeNull();
    const again = await startLogin(q, 'ana@x.com', tempPassword, t1);
    expect(again).toMatchObject({ ok: true, next: 'enroll' });
    // o código antigo e os códigos de recuperação antigos não valem mais
    if (again.ok) await expect(completeMfa(q, again.token, s.codes[0]!, KEY, t1)).rejects.toThrow();
  }, 40_000);

  it('resetar senha: nova temporária, a antiga morre, sessões caem, troca obrigatória', async () => {
    const { user, tempPassword } = await adminCreateUser(q, boss.actor, { email: 'ana@x.com', role: 'viewer' });
    const s = await enrolledSession('ana@x.com', tempPassword);
    const novo = await resetUserPassword(q, boss.actor, user.id);
    expect(novo).not.toBe(tempPassword);
    expect(await getSession(q, s.token, T0)).toBeNull();
    expect(await startLogin(q, 'ana@x.com', tempPassword, T0)).toEqual({ ok: false, reason: 'invalid' });
    expect(await startLogin(q, 'ana@x.com', novo, T0)).toMatchObject({ ok: true });
    expect((await listUsers(q)).find((x) => x.id === user.id)?.must_change_password).toBe(true);
    expect(JSON.stringify(await listAudit(q))).not.toContain(novo);
  }, 40_000);

  it('desbloquear zera o bloqueio por tentativas', async () => {
    const { user } = await adminCreateUser(q, boss.actor, { email: 'ana@x.com', role: 'viewer' });
    await q.query(`update users set locked_until = $2::timestamptz, failed_logins = 3 where id = $1`, [user.id, new Date(Date.now() + 600_000).toISOString()]);
    await unlockUser(q, boss.actor, user.id);
    expect((await q.query<{ locked_until: Date | null; failed_logins: number }>('select locked_until, failed_logins from users where id = $1', [user.id]))[0]).toEqual({ locked_until: null, failed_logins: 0 });
  }, 30_000);
});

describe('trocar a própria senha', () => {
  async function ana() {
    const { user, tempPassword } = await adminCreateUser(q, boss.actor, { email: 'ana@x.com', role: 'viewer' });
    const a = await startLogin(q, 'ana@x.com', tempPassword, T0);
    const b = await startLogin(q, 'ana@x.com', tempPassword, T0);
    if (!a.ok || !b.ok) throw new Error('login');
    return { user, tempPassword, tokenA: a.token, tokenB: b.token };
  }

  it('valida a atual e a nova; sucesso limpa a flag e derruba só as OUTRAS sessões', async () => {
    const { user, tempPassword, tokenA, tokenB } = await ana();
    await expect(changePassword(q, user.id, sha256Hex(tokenA), 'errada-errada-1', 'uma-senha-nova-longa')).rejects.toMatchObject({ code: 'bad_password' });
    await expect(changePassword(q, user.id, sha256Hex(tokenA), tempPassword, 'curta')).rejects.toMatchObject({ code: 'weak_password' });
    await expect(changePassword(q, user.id, sha256Hex(tokenA), tempPassword, tempPassword)).rejects.toMatchObject({ code: 'same_password' });
    await changePassword(q, user.id, sha256Hex(tokenA), tempPassword, 'uma-senha-nova-longa');
    expect((await listUsers(q)).find((u) => u.id === user.id)?.must_change_password).toBe(false);
    expect(await q.query('select 1 from sessions where id = $1', [sha256Hex(tokenA)])).toHaveLength(1);
    expect(await q.query('select 1 from sessions where id = $1', [sha256Hex(tokenB)])).toHaveLength(0);
    expect(await startLogin(q, 'ana@x.com', tempPassword, T0)).toEqual({ ok: false, reason: 'invalid' });
    expect(await startLogin(q, 'ana@x.com', 'uma-senha-nova-longa', T0)).toMatchObject({ ok: true });
    expect(JSON.stringify(await listAudit(q, { entity: 'user' }))).not.toContain('uma-senha-nova-longa');
  }, 60_000);
});
