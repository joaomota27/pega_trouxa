import { getSettings } from '@desvio/db';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { PageHead } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { saveAllowlistAction, saveLimitsAction, saveRetentionAction } from './actions';

export const metadata = { title: 'Config' };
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
      <PageHead title="Config" sub="Tetos, janelas e listas de isenção." />
      <div className="grid2">
        <div className="card">
          <h2>Tetos e janelas</h2>
          <ActionForm action={saveLimitsAction}>
            <div className="field">
              <label htmlFor="hourlyCap">Teto de encaminhamentos por hora</label>
              <input id="hourlyCap" name="hourlyCap" type="number" min={0} defaultValue={a.hourlyCap ?? 1000} disabled={!admin} />
              <p className="hint">Protege o domínio de recuperação. Passou do teto, a página completa é servida. 0 desliga o encaminhamento.</p>
            </div>
            <div className="field">
              <label htmlFor="ttlHours">Janela do fingerprint (horas)</label>
              <input id="ttlHours" name="ttlHours" type="number" min={0.02} step={0.5} defaultValue={(a.ttlSec ?? 86400) / 3600} disabled={!admin} />
              <p className="hint">Dentro da janela, o 2º hit em diante entra na alocação. Fora dela volta a ser primeiro hit.</p>
            </div>
            {admin && <SubmitButton>Salvar</SubmitButton>}
          </ActionForm>
        </div>

        <div className="card">
          <h2>Retenção de log</h2>
          <ActionForm action={saveRetentionAction}>
            <div className="field">
              <label htmlFor="days">Dias de decision_log e beacon_log</label>
              <input id="days" name="days" type="number" min={1} max={3650} defaultValue={ret?.log_days ?? 30} disabled={!admin} />
              <p className="hint">Quem apaga é a função <code>purge_logs()</code>; agende-a (cron ou pg_cron). O log guarda a query crua para o replay: a retenção é o limite da exposição.</p>
            </div>
            {admin && <SubmitButton>Salvar</SubmitButton>}
          </ActionForm>
        </div>
      </div>

      <div className="card">
        <h2>Allowlist</h2>
        <p className="muted">Isentos de score, rate limit e alocação (sempre página completa). Não isentam o bloqueio de crawler de IA. IPs são só IPv4 (endereço ou CIDR, ex.: <code>203.0.113.0/24</code>).</p>
        <ActionForm action={saveAllowlistAction}>
          <div className="grid2">
            <div className="field"><label htmlFor="ownIps">IPs próprios</label><textarea id="ownIps" name="ownIps" defaultValue={list(s['ownIps'])} disabled={!admin} /></div>
            <div className="field"><label htmlFor="ownAsns">ASNs próprios</label><textarea id="ownAsns" name="ownAsns" defaultValue={list(s['ownAsns'])} disabled={!admin} /></div>
            <div className="field"><label htmlFor="clientIps">IPs de clientes</label><textarea id="clientIps" name="clientIps" defaultValue={list(s['clientIps'])} disabled={!admin} /></div>
            <div className="field"><label htmlFor="clientAsns">ASNs de clientes</label><textarea id="clientAsns" name="clientAsns" defaultValue={list(s['clientAsns'])} disabled={!admin} /></div>
          </div>
          {admin && <SubmitButton>Salvar listas</SubmitButton>}
        </ActionForm>
      </div>
    </>
  );
}
