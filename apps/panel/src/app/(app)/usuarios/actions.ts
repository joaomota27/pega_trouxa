'use server';

import { revalidatePath } from 'next/cache';
import { sql } from '@/lib/db';
import { done, fail, messageOf, str, type ActionState } from '@/lib/form';
import { actorOf, requireAdmin } from '@/lib/session';
import { adminCreateUser, resetUserPassword, resetUserTotp, setUserDisabled, setUserRole, unlockUser } from '@/lib/users';

const refresh = () => revalidatePath('/usuarios');

export async function createUserAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    const role = str(fd, 'role') === 'admin' ? 'admin' : 'viewer';
    const { user, tempPassword } = await adminCreateUser(sql(), actorOf(admin), { email: str(fd, 'email'), role });
    refresh();
    return done(`Usuário ${user.email} criado. Senha temporária (aparece só agora, copie): ${tempPassword}`);
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function setRoleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await setUserRole(sql(), actorOf(admin), str(fd, 'id'), str(fd, 'role') === 'admin' ? 'admin' : 'viewer');
    refresh();
    return done('Papel atualizado.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function setDisabledAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await setUserDisabled(sql(), actorOf(admin), str(fd, 'id'), str(fd, 'disabled') === 'true');
    refresh();
    return done('Atualizado. Sessões abertas dessa conta foram encerradas.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function resetTotpAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await resetUserTotp(sql(), actorOf(admin), str(fd, 'id'));
    refresh();
    return done('2FA removido. No próximo login a pessoa configura de novo.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function resetPasswordAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    const temp = await resetUserPassword(sql(), actorOf(admin), str(fd, 'id'));
    refresh();
    return done(`Nova senha temporária (aparece só agora, copie): ${temp}`);
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function unlockAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await unlockUser(sql(), actorOf(admin), str(fd, 'id'));
    refresh();
    return done('Desbloqueado.');
  } catch (e) {
    return fail(messageOf(e));
  }
}
