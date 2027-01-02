import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Badge, PageHead } from '@/components/ui';
import { requireSessionUser } from '@/lib/session';
import { changePasswordAction } from './actions';

export const metadata = { title: 'Conta' };
export const dynamic = 'force-dynamic';

export default async function AccountPage() {
  const user = await requireSessionUser();
  return (
    <>
      <PageHead eyebrow="Conta" title="Conta" sub={user.email}>
        <Badge kind={user.role === 'admin' ? 'ENCAMINHAR' : 'draft'}>{user.role === 'admin' ? 'administrador' : 'somente leitura'}</Badge>
      </PageHead>
      {user.mustChangePassword && (
        <div className="banner">
          <span>Você entrou com uma <b>senha temporária</b>. Defina a sua para liberar o painel.</span>
        </div>
      )}
      <div className="card" style={{ maxWidth: 480 }}>
        <h2>Trocar senha</h2>
        <ActionForm action={changePasswordAction}>
          <div className="field"><label htmlFor="current">Senha atual</label><input id="current" name="current" type="password" autoComplete="current-password" required /></div>
          <div className="field"><label htmlFor="next">Nova senha (12+ caracteres)</label><input id="next" name="next" type="password" autoComplete="new-password" minLength={12} required /></div>
          <div className="field"><label htmlFor="confirm">Repita a nova senha</label><input id="confirm" name="confirm" type="password" autoComplete="new-password" minLength={12} required /></div>
          <SubmitButton>Trocar senha</SubmitButton>
          <p className="hint" style={{ marginTop: 10 }}>As suas outras sessões abertas são encerradas.</p>
        </ActionForm>
      </div>
    </>
  );
}
