import { redirect } from 'next/navigation';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Badge, Help, PageHead, fmtDate } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { listUsers } from '@/lib/users';
import { createUserAction, resetPasswordAction, resetTotpAction, setDisabledAction, setRoleAction, unlockAction } from './actions';

export const metadata = { title: 'Pessoas com acesso' };
export const dynamic = 'force-dynamic';

export default async function UsersPage() {
  const me = await requireUser();
  if (me.role !== 'admin') redirect('/');
  const users = await listUsers(sql());
  const now = Date.now();
  return (
    <>
      <PageHead eyebrow="Ajustes" title="Pessoas com acesso" sub="Quem pode entrar neste painel. Todo acesso pede senha e código do celular (2FA)." />
      <Help>
        <p><b>Administrador</b> pode mudar tudo. <b>Somente leitura</b> só enxerga: serve para sócio ou sócia que só acompanha os números.</p>
        <p>Ao criar uma pessoa, o sistema mostra uma senha temporária <b>uma única vez</b>: copie e envie. No primeiro acesso ela troca a senha e liga o código do celular.</p>
      </Help>
      <div className="card" style={{ padding: 0 }}>
        <div className="tablewrap">
          <table>
            <thead><tr><th>E-mail</th><th>Permissão</th><th>Código do celular (2FA)</th><th>Situação</th><th>Entrou em</th><th /></tr></thead>
            <tbody>
              {users.map((u) => {
                const mine = u.id === me.id;
                const locked = u.locked_until !== null && new Date(u.locked_until).getTime() > now;
                return (
                  <tr key={u.id}>
                    <td>{u.email}{mine && <span className="muted"> (você)</span>}</td>
                    <td><Badge kind={u.role === 'admin' ? 'ENCAMINHAR' : 'draft'}>{u.role === 'admin' ? 'administrador' : 'somente leitura'}</Badge></td>
                    <td>{u.totp_enabled ? <Badge kind="active">ativo</Badge> : <Badge kind="draft">pendente</Badge>}</td>
                    <td>
                      {u.disabled ? <Badge kind="blocked">desativado</Badge> : locked ? <Badge kind="rate_limited">bloqueado</Badge> : u.must_change_password ? <Badge kind="draft">senha temporária</Badge> : <Badge kind="active">ativo</Badge>}
                    </td>
                    <td className="muted">{fmtDate(u.created_at)}</td>
                    <td>
                      {!mine && (
                        <div className="row" style={{ gap: 6 }}>
                          <ActionForm action={setRoleAction}>
                            <input type="hidden" name="id" value={u.id} />
                            <input type="hidden" name="role" value={u.role === 'admin' ? 'viewer' : 'admin'} />
                            <SubmitButton variant="plain" small confirm={`Mudar ${u.email} para ${u.role === 'admin' ? 'somente leitura' : 'administrador'}?`}>{u.role === 'admin' ? 'Passar para leitura' : 'Tornar administrador'}</SubmitButton>
                          </ActionForm>
                          <ActionForm action={setDisabledAction}>
                            <input type="hidden" name="id" value={u.id} />
                            <input type="hidden" name="disabled" value={String(!u.disabled)} />
                            <SubmitButton variant={u.disabled ? 'plain' : 'danger'} small confirm={u.disabled ? undefined : `Desativar ${u.email}? As sessões abertas caem agora.`}>{u.disabled ? 'Reativar' : 'Desativar'}</SubmitButton>
                          </ActionForm>
                          <ActionForm action={resetTotpAction}>
                            <input type="hidden" name="id" value={u.id} />
                            <SubmitButton variant="plain" small confirm={`Remover o 2FA de ${u.email}? A pessoa vai configurar de novo no próximo login.`}>Refazer código do celular</SubmitButton>
                          </ActionForm>
                          <ActionForm action={resetPasswordAction}>
                            <input type="hidden" name="id" value={u.id} />
                            <SubmitButton variant="plain" small confirm={`Gerar nova senha temporária para ${u.email}? A atual deixa de valer.`}>Nova senha temporária</SubmitButton>
                          </ActionForm>
                          {locked && (
                            <ActionForm action={unlockAction}>
                              <input type="hidden" name="id" value={u.id} />
                              <SubmitButton variant="plain" small>Desbloquear</SubmitButton>
                            </ActionForm>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h2>Dar acesso a mais uma pessoa</h2>
        <p className="muted">A senha temporária aparece uma única vez, logo após criar.</p>
        <ActionForm action={createUserAction}>
          <div className="row">
            <div className="field" style={{ flex: 2 }}><label htmlFor="email">E-mail</label><input id="email" name="email" type="email" required autoComplete="off" /></div>
            <div className="field"><label htmlFor="role">Permissão</label><select id="role" name="role" defaultValue="viewer"><option value="viewer">somente leitura</option><option value="admin">administrador</option></select></div>
            <SubmitButton>Criar acesso</SubmitButton>
          </div>
        </ActionForm>
      </div>
    </>
  );
}
