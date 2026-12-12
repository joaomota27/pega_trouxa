import 'server-only';
import type { Actor } from '@desvio/db';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { getSession, SESSION_HOURS, type ActiveSession, type SessionUser } from './auth';
import { sql } from './db';
import { env } from './env';

const COOKIE = 'desvio_session';

export async function setSessionCookie(token: string, maxAgeSec: number): Promise<void> {
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.secureCookies(),
    path: '/',
    maxAge: maxAgeSec,
  });
}

export const FULL_SESSION_SECONDS = SESSION_HOURS * 3600;
export const PENDING_SESSION_SECONDS = 10 * 60;

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(COOKIE);
}

export async function currentToken(): Promise<string | undefined> {
  return (await cookies()).get(COOKIE)?.value;
}

/** Sessão da requisição, uma consulta por render. */
export const getCurrent = cache(async (): Promise<ActiveSession | null> => {
  // cookies() primeiro: é o que marca a rota como dinâmica (sem isso o build tenta renderizar com banco)
  const token = await currentToken();
  return getSession(sql(), token);
});

/** Sessão COM MFA; não olha a senha temporária (usado pela própria página de conta). */
export async function requireSessionUser(): Promise<SessionUser> {
  const s = await getCurrent();
  if (!s?.mfaVerified) redirect('/login');
  return s.user;
}

/** Páginas e ações: sessão com MFA e senha já trocada. Senha temporária leva à tela de conta. */
export async function requireUser(): Promise<SessionUser> {
  const u = await requireSessionUser();
  if (u.mustChangePassword) redirect('/conta');
  return u;
}

export class ForbiddenError extends Error {
  constructor() {
    super('apenas administradores alteram a configuração');
    this.name = 'ForbiddenError';
  }
}

/** Server actions que escrevem. Sessão revalidada A CADA ação: não confia na página que a renderizou. */
export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role !== 'admin') throw new ForbiddenError();
  return user;
}

export const actorOf = (u: SessionUser): Actor => ({ id: u.id, label: u.email });
