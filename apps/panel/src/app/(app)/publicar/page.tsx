import { listAudit, pendingChanges } from '@desvio/db';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { PageHead, fmtDate } from '@/components/ui';
import { sql } from '@/lib/db';
import { env } from '@/lib/env';
import { requireUser } from '@/lib/session';
import { resendAction } from './actions';
import { PublishBox } from './PublishBox';

export const metadata = { title: 'Publicar' };
export const dynamic = 'force-dynamic';

const show = (v: unknown): string => (v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v));

export default async function PublishPage() {
  const user = await requireUser();
  const q = sql();
  const [p, history] = await Promise.all([pendingChanges(q), listAudit(q, { entity: 'config', limit: 10 })]);
  const admin = user.role === 'admin';
  return (
    <>
      <PageHead title="Publicar" sub="O edge só enxerga o que foi publicado. Configurar aqui não muda o tráfego até publicar.">
        <span className="muted mono">ativa: {p.activeVersion ?? 'nenhuma'}</span>
      </PageHead>

      {!env.kv() && (
        <div className="banner info">
          <span>KV do Cloudflare não configurado: publicar grava o snapshot no banco, mas o edge não é atualizado até definir CF_ACCOUNT_ID, CF_KV_NAMESPACE_ID e CF_API_TOKEN.</span>
        </div>
      )}
      {p.error && <div className="banner err"><span>A configuração atual não pode ser publicada: {p.error}</span></div>}

      <div className="card">
        <h2>Alterações pendentes</h2>
        {!p.pending && !p.error ? (
          <p className="muted">Nenhuma. A versão ativa reflete a configuração atual.</p>
        ) : (
          <div className="tablewrap">
            <table>
              <thead><tr><th>Campo</th><th>Antes</th><th>Depois</th></tr></thead>
              <tbody>
                {p.diff.map((d) => (
                  <tr key={d.path}>
                    <td className="mono">{d.path}</td>
                    <td className="mono muted">{show(d.before)}</td>
                    <td className="mono">{show(d.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {admin && (
          <div className="row" style={{ marginTop: 14, alignItems: 'center' }}>
            <PublishBox
              diff={p.diff.map((d) => ({ path: d.path, before: show(d.before), after: show(d.after) }))}
              error={p.error}
              pending={p.pending}
              activeVersion={p.activeVersion}
              nextVersion={p.nextVersion}
            />
            <ActionForm action={resendAction}>
              <SubmitButton variant="plain">Reenviar versão ativa ao KV</SubmitButton>
            </ActionForm>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Últimas publicações</h2>
        {history.length === 0 ? (
          <p className="muted">Nenhuma ainda.</p>
        ) : (
          <table>
            <thead><tr><th>Quando</th><th>Quem</th><th>Versão</th></tr></thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td>{fmtDate(h.ts)}</td>
                  <td>{h.actor_label}</td>
                  <td className="mono">{h.entity_id}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
