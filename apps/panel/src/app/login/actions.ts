'use server';

import { redirect } from 'next/navigation';
import { AuthError, completeMfa, confirmEnrollment, logout, startLogin } from '@/lib/auth';
import { sql } from '@/lib/db';
import { env } from '@/lib/env';
import { done, fail, str, type ActionState } from '@/lib/form';
import { clearSessionCookie, currentToken, FULL_SESSION_SECONDS, PENDING_SESSION_SECONDS, setSessionCookie } from '@/lib/session';

/** Mesma frase para e-mail inexistente, senha errada e conta desabilitada. */
const INVALID = 'E-mail ou senha incorretos.';

export async function loginAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const email = str(fd, 'email');
  const password = typeof fd.get('password') === 'string' ? (fd.get('password') as string) : '';
  if (!email || !password) return fail(INVALID);
  const r = await startLogin(sql(), email, password);
  if (!r.ok) return fail(r.reason === 'locked' ? 'Conta bloqueada por excesso de tentativas. Tente novamente em 15 minutos.' : INVALID);
  await setSessionCookie(r.token, PENDING_SESSION_SECONDS);
  redirect(r.next === 'totp' ? '/login/two-factor' : '/login/enroll');
}

export async function twoFactorAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const token = await currentToken();
  if (!token) redirect('/login');
  let ok: boolean;
  try {
    ok = await completeMfa(sql(), token, str(fd, 'code'), env.totpKey());
  } catch (e) {
    if (e instanceof AuthError && e.code === 'no_session') redirect('/login');
    if (e instanceof AuthError) return fail(e.message);
    throw e;
  }
  if (!ok) return fail('Código inválido ou já usado.');
  await setSessionCookie(token, FULL_SESSION_SECONDS);
  redirect('/');
}

export interface EnrollState {
  ok: boolean;
  message: string;
  codes?: string[];
}

export async function enrollAction(_prev: EnrollState | null, fd: FormData): Promise<EnrollState> {
  const token = await currentToken();
  if (!token) redirect('/login');
  try {
    const codes = await confirmEnrollment(sql(), token, str(fd, 'code'), env.totpKey());
    if (!codes) return fail('Código inválido. Confira o horário do celular e tente de novo.') as EnrollState;
    await setSessionCookie(token, FULL_SESSION_SECONDS);
    return { ...(done('2FA ativado.') as EnrollState), codes };
  } catch (e) {
    if (e instanceof AuthError && e.code === 'no_session') redirect('/login');
    if (e instanceof AuthError) return fail(e.message) as EnrollState;
    throw e;
  }
}

export async function logoutAction(): Promise<void> {
  await logout(sql(), await currentToken());
  await clearSessionCookie();
  redirect('/login');
}
