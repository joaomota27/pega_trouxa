import { listAudit, pendingChanges } from '@desvio/db';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Help, PageHead, fmtDate } from '@/components/ui';
import { sql } from '@/lib/db';
import { env } from '@/lib/env';
import { requireUser } from '@/lib/session';
import { resendAction } from './actions';
import { PublishBox } from './PublishBox';
import { pathLabel, valueText } from '@/lib/words';

export const metadata = { title: 'Publicar' };
export const dynamic = 'force-dynamic';

export default async function PublishPage() {
  const user = await requireUser();
  const q = sql();
  const [p, history] = await Promise.all([pendingChanges(q), listAudit(q, { entity: 'config', limit: 10 })]);
  const admin = user.role === 'admin';
  return (
    <>
      <PageHead eyebrow="Para começar" title="Publicar" sub="Tudo o que você muda no painel só vale no ar depois de publicar.">
        <span className="muted mono">no ar agora: {p.activeVersion ?? 'nada ainda'}</span>
      </PageHead>
      <Help>
        <p>Pense como um rascunho: você mexe nas telas à vontade e nada muda para os visitantes. Quando estiver pronto, volte aqui, confira a lista de mudanças e clique em <b>Publicar</b>. É isso que coloca tudo no ar.</p>
        <p>Errou? Corrija nas telas e publique de novo.</p>
      </Help>

      {!env.kv() && (
        <div className="banner info">
          <span>A ligação com a Cloudflare não está configurada: publicar salva aqui, mas não chega ao ar. Peça a quem instalou o sistema para preencher CF_ACCOUNT_ID, CF_KV_NAMESPACE_ID e CF_API_TOKEN.</span>
        </div>
      )}
      {p.error && <div className="banner err"><span>Ainda não dá para publicar: {p.error}</span></div>}

      <div className="card">
        <h2>Mudanças esperando para ir ao ar</h2>
        {!p.pending && !p.error ? (
          <p className="muted">Nenhuma. O que está no ar é igual ao que está no painel.</p>
        ) : (
          <div className="tablewrap">
            <table>
              <thead><tr><th>O que mudou</th><th>Estava</th><th>Vai ficar</th></tr></thead>
              <tbody>
                {p.diff.map((d) => (
                  <tr key={d.path}>
                    <td>{pathLabel(d.path)}</td>
                    <td className="muted">{valueText(d.path, d.before)}</td>
                    <td>{valueText(d.path, d.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {admin && (
          <div className="row" style={{ marginTop: 14, alignItems: 'center' }}>
            <PublishBox
              diff={p.diff.map((d) => ({ path: pathLabel(d.path), before: valueText(d.path, d.before), after: valueText(d.path, d.after) }))}
              error={p.error}
              pending={p.pending}
              activeVersion={p.activeVersion}
              nextVersion={p.nextVersion}
            />
            <ActionForm action={resendAction}>
              <SubmitButton variant="plain">Reenviar o que está no ar</SubmitButton>
            </ActionForm>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Últimas vezes que você publicou</h2>
        {history.length === 0 ? (
          <p className="muted">Nenhuma ainda.</p>
        ) : (
          <div className="tablewrap">
            <table>
              <thead><tr><th>Quando</th><th>Quem</th><th>Código da versão</th></tr></thead>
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
          </div>
        )}
      </div>
    </>
  );
}
