import { listAudit } from '@desvio/db';
import { PageHead, fmtDate } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { AUDIT_ACTION_LABEL, ENTITY_LABEL, pathLabel, valueText } from '@/lib/words';

export const metadata = { title: 'Histórico de mudanças' };
export const dynamic = 'force-dynamic';

const ENTITIES = ['settings', 'domain', 'rule', 'config', 'retention', 'user'];

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireUser();
  const raw = (await searchParams)['entity'];
  const entity = typeof raw === 'string' && ENTITIES.includes(raw) ? raw : undefined;
  const rows = await listAudit(sql(), entity ? { entity, limit: 200 } : { limit: 200 });
  return (
    <>
      <PageHead eyebrow="Ajustes" title="Histórico de mudanças" sub="Tudo o que foi alterado no painel: quem, quando e o que mudou. Ninguém consegue editar ou apagar este histórico.">
        <form method="get" className="row" style={{ alignItems: 'center' }}>
          <select name="entity" defaultValue={entity ?? ''} aria-label="Tipo de mudança"><option value="">tudo</option>{ENTITIES.map((e) => <option key={e} value={e}>{ENTITY_LABEL[e] ?? e}</option>)}</select>
          <button type="submit">Filtrar</button>
        </form>
      </PageHead>
      <div className="card" style={{ padding: 0 }}>
        <div className="tablewrap">
          <table>
            <thead><tr><th>Quando</th><th>Quem</th><th>O que fez</th><th>Sobre o quê</th><th>Detalhes</th></tr></thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={5} className="muted">Nada registrado ainda.</td></tr>}
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="mono">{fmtDate(r.ts)}</td>
                  <td>{r.actor_label}</td>
                  <td>{AUDIT_ACTION_LABEL[r.action] ?? r.action}</td>
                  <td className="mono">{ENTITY_LABEL[r.entity] ?? r.entity}{r.entity_id ? <span className="muted"> · {r.entity_id.length > 18 ? r.entity_id.slice(0, 18) + '…' : r.entity_id}</span> : null}</td>
                  <td>
                    {r.diff.length === 0 ? <span className="muted">—</span> : (
                      <details>
                        <summary>ver {r.diff.length} mudança(s)</summary>
                        <table style={{ marginTop: 6 }}>
                          <tbody>
                            {r.diff.map((d) => (
                              <tr key={d.path}><td>{pathLabel(d.path)}</td><td className="muted">{valueText(d.path, d.before)}</td><td>{valueText(d.path, d.after)}</td></tr>
                            ))}
                          </tbody>
                        </table>
                      </details>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
