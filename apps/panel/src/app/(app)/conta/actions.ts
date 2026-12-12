'use server';

import { redirect } from 'next/navigation';
import { sha256Hex } from '@/lib/crypto';
import { sql } from '@/lib/db';
import { fail, messageOf, type ActionState } from '@/lib/form';
import { currentToken, requireSessionUser } from '@/lib/session';
import { changePassword } from '@/lib/users';

/** Única ação liberada com senha temporária: por isso usa requireSessionUser, não requireAdmin. */
export async function changePasswordAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireSessionUser();
  const token = await currentToken();
  const get = (k: string) => (typeof fd.get(k) === 'string' ? (fd.get(k) as string) : '');
  if (!token) redirect('/login');
  if (get('next') !== get('confirm')) return fail('A confirmação não confere com a nova senha.');
  try {
    await changePassword(sql(), user.id, sha256Hex(token), get('current'), get('next'));
  } catch (e) {
    return fail(messageOf(e));
  }
  redirect('/');
}
