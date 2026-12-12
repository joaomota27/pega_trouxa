import { redirect } from 'next/navigation';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { getCurrent } from '@/lib/session';
import { twoFactorAction } from '../actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Verificação em duas etapas' };

export default async function TwoFactorPage() {
  const s = await getCurrent();
  if (!s) redirect('/login');
  if (s.mfaVerified) redirect('/');
  return (
    <main className="authwrap">
      <div className="authcard">
        <h1>Verificação em duas etapas</h1>
        <p className="muted">Código de 6 dígitos do app autenticador, ou um código de recuperação.</p>
        <ActionForm action={twoFactorAction}>
          <div className="field">
            <label htmlFor="code">Código</label>
            <input id="code" name="code" type="text" inputMode="text" autoComplete="one-time-code" required autoFocus spellCheck={false} />
          </div>
          <SubmitButton>Entrar</SubmitButton>
        </ActionForm>
        <p className="hint" style={{ marginTop: 14 }}>
          <a href="/login">Voltar</a>
        </p>
      </div>
    </main>
  );
}
