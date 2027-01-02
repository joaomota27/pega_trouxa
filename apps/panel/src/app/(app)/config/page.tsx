import { getSettings } from '@desvio/db';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Help, PageHead } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { saveAllowlistAction, saveLimitsAction, saveRetentionAction } from './actions';

export const metadata = { title: 'Limites e isentos' };
export const dynamic = 'force-dynamic';

const list = (v: unknown): string => (Array.isArray(v) ? v.join('\n') : '');

export default async function ConfigPage() {
  const user = await requireUser();
  const admin = user.role === 'admin';
  const q = sql();
  const s = await getSettings(q);
  const [ret] = await q.query<{ log_days: number }>('select log_days from retention where singleton');
  const a = (s['allocation'] ?? {}) as { hourlyCap?: number; ttlSec?: number };

  return (
    <>
      <PageHead eyebrow="Ajustes" title="Limites e isentos" sub="Proteções do sistema e quem nunca deve ser desviado." />
      <Help>
        <p><b>Limites</b> evitam exagero: quantos visitantes podem ser desviados por hora e por quanto tempo o sistema lembra de cada visitante.</p>
        <p><b>Isentos</b> são pessoas e redes que sempre veem a página completa, como você, sua equipe e seus clientes. Se você testa a página do seu computador, coloque o seu IP aqui.</p>
      </Help>
      <div className="grid2">
        <div className="card">
          <h2>Limites</h2>
          <ActionForm action={saveLimitsAction}>
            <div className="field">
              <label htmlFor="hourlyCap">Máximo de visitantes desviados por hora</label>
              <input id="hourlyCap" name="hourlyCap" type="number" min={0} defaultValue={a.hourlyCap ?? 1000} disabled={!admin} />
              <p className="hint">Protege a sua página de recuperação contra excesso de visitas. Passou do máximo, o visitante vê a página completa. Coloque 0 para não desviar ninguém.</p>
            </div>
            <div className="field">
              <label htmlFor="ttlHours">Por quantas horas lembrar de cada visitante</label>
              <input id="ttlHours" name="ttlHours" type="number" min={0.02} step={0.5} defaultValue={(a.ttlSec ?? 86400) / 3600} disabled={!admin} />
              <p className="hint">Se o visitante voltar dentro deste prazo, ele pode ser desviado. Depois do prazo, conta como primeira visita de novo.</p>
            </div>
            {admin && <SubmitButton>Salvar</SubmitButton>}
          </ActionForm>
        </div>

        <div className="card">
          <h2>Por quanto tempo guardar o histórico</h2>
          <ActionForm action={saveRetentionAction}>
            <div className="field">
              <label htmlFor="days">Dias de histórico de visitas</label>
              <input id="days" name="days" type="number" min={1} max={3650} defaultValue={ret?.log_days ?? 30} disabled={!admin} />
              <p className="hint">O histórico guarda o endereço completo acessado, então quanto menos dias, menos dados pessoais guardados. A limpeza é feita pela rotina <code>purge_logs()</code> do banco; ela precisa ser agendada para apagar de fato.</p>
            </div>
            {admin && <SubmitButton>Salvar</SubmitButton>}
          </ActionForm>
        </div>
      </div>

      <div className="card">
        <h2>Isentos: quem nunca é desviado</h2>
        <p className="muted">Quem estiver nestas listas sempre vê a página completa. Um item por linha. IPs: só IPv4, um endereço ou uma faixa (ex.: <code>203.0.113.0/24</code>). Redes (ASN): só o número. Isto não libera robôs de IA, que continuam bloqueados.</p>
        <ActionForm action={saveAllowlistAction}>
          <div className="grid2">
            <div className="field"><label htmlFor="ownIps">Seus IPs</label><textarea id="ownIps" name="ownIps" defaultValue={list(s['ownIps'])} disabled={!admin} /></div>
            <div className="field"><label htmlFor="ownAsns">Suas redes (ASN)</label><textarea id="ownAsns" name="ownAsns" defaultValue={list(s['ownAsns'])} disabled={!admin} /></div>
            <div className="field"><label htmlFor="clientIps">IPs de clientes</label><textarea id="clientIps" name="clientIps" defaultValue={list(s['clientIps'])} disabled={!admin} /></div>
            <div className="field"><label htmlFor="clientAsns">Redes de clientes (ASN)</label><textarea id="clientAsns" name="clientAsns" defaultValue={list(s['clientAsns'])} disabled={!admin} /></div>
          </div>
          {admin && <SubmitButton>Salvar isentos</SubmitButton>}
        </ActionForm>
      </div>
    </>
  );
}
