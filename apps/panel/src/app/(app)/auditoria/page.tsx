import { listAudit } from '@desvio/db';
import { PageHead, fmtDate } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';

export const metadata = { title: 'Auditoria' };
export const dynamic = 'force-dynamic';

const ENTITIES = ['settings', 'domain', 'rule', 'config', 'retention', 'user'];
const show = (v: unknown): string => (v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v));

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireUser();
  const raw = (await searchParams)['entity'];
  const entity = typeof raw === 'string' && ENTITIES.includes(raw) ? raw : undefined;
  const rows = await listAudit(sql(), entity ? { entity, limit: 200 } : { limit: 200 });
  return (
    <>
      <PageHead title="Auditoria" sub="Toda alteração de configuração: quem, quando e o que mudou. Não pode ser editada nem apagada.">
        <form method="get" className="row" style={{ alignItems: 'center' }}>
          <select name="entity" defaultValue={entity ?? ''} aria-label="Entidade"><option value="">tudo</option>{ENTITIES.map((e) => <option key={e}>{e}</option>)}</select>
          <button type="submit">Filtrar</button>
        </form>
      </PageHead>
      <div className="card" style={{ padding: 0 }}>
        <div className="tablewrap">
          <table>
            <thead><tr><th>Quando</th><th>Quem</th><th>Ação</th><th>Entidade</th><th>Mudanças</th></tr></thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={5} className="muted">Nada registrado.</td></tr>}
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="mono">{fmtDate(r.ts)}</td>
                  <td>{r.actor_label}</td>
                  <td>{r.action}</td>
                  <td className="mono">{r.entity}{r.entity_id ? <span className="muted"> · {r.entity_id.length > 18 ? r.entity_id.slice(0, 18) + '…' : r.entity_id}</span> : null}</td>
                  <td>
                    {r.diff.length === 0 ? <span className="muted">—</span> : (
                      <details>
                        <summary>{r.diff.length} campo(s)</summary>
                        <table style={{ marginTop: 6 }}>
                          <tbody>
                            {r.diff.map((d) => (
                              <tr key={d.path}><td className="mono">{d.path}</td><td className="mono muted">{show(d.before)}</td><td className="mono">{show(d.after)}</td></tr>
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
