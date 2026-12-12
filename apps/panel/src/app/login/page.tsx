import { redirect } from 'next/navigation';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { getCurrent } from '@/lib/session';
import { loginAction } from './actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Entrar' };

export default async function LoginPage() {
  const s = await getCurrent();
  if (s?.mfaVerified) redirect('/');
  return (
    <main className="authwrap">
      <div className="authcard">
        <div className="brand" style={{ padding: 0, marginBottom: 18 }}>
          <i /> DESVIO
        </div>
        <h1>Entrar</h1>
        <p className="muted">Acesso restrito. A verificação em duas etapas é obrigatória.</p>
        <ActionForm action={loginAction}>
          <div className="field">
            <label htmlFor="email">E-mail</label>
            <input id="email" name="email" type="email" autoComplete="username" required autoFocus />
          </div>
          <div className="field">
            <label htmlFor="password">Senha</label>
            <input id="password" name="password" type="password" autoComplete="current-password" required />
          </div>
          <SubmitButton>Continuar</SubmitButton>
        </ActionForm>
      </div>
    </main>
  );
}
