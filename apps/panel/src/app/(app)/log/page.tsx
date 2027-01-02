import { listDecisions, type DecisionFilter } from '@desvio/db';
import Link from 'next/link';
import { LiveToggle } from '@/components/LiveToggle';
import { Badge, Help, PageHead, fmtDate } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { DECISION_LABEL, EDGE_ACTION_LABEL, reasonLabel } from '@/lib/words';

export const metadata = { title: 'Visitas em tempo real' };
export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? '') : (v ?? '')).trim();

export default async function LogPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireUser();
  const sp = await searchParams;
  const f: DecisionFilter = { limit: Math.min(Math.max(Number(one(sp['limit'])) || 100, 10), 500) };
  const decision = one(sp['decision']);
  if (decision === 'COMPLETA' || decision === 'ENCAMINHAR' || decision === 'REDUZIDA') f.decision = decision;
  const action = one(sp['action']);
  if (action === 'served' || action === 'redirected' || action === 'blocked' || action === 'rate_limited' || action === 'reduced') f.action = action;
  if (one(sp['host'])) f.host = one(sp['host']).toLowerCase();
  if (one(sp['fp'])) f.fp = one(sp['fp']);
  if (one(sp['rcid'])) f.rcid = one(sp['rcid']);
  if (/^[a-z_]{1,40}$/.test(one(sp['reason']))) f.reason = one(sp['reason']);
  const rows = await listDecisions(sql(), f);

  return (
    <>
      <PageHead eyebrow="Controle do tráfego" title="Visitas em tempo real" sub="Cada linha é uma visita ao seu site ou a uma cópia, da mais nova para a mais antiga.">
        <LiveToggle />
      </PageHead>

      <Help>
        <p>Aqui você vê o que o sistema decidiu em cada visita: mostrou a página completa, desviou o visitante ou mandou para a página segura, e <b>por quê</b>. Use os filtros para achar um caso. Clique em <b>ver detalhes</b> para abrir a visita.</p>
      </Help>
      <form method="get" className="card">
        <div className="row">
          <div className="field"><label htmlFor="decision">O que o sistema decidiu</label>
            <select id="decision" name="decision" defaultValue={decision}><option value="">todas</option><option value="COMPLETA">Página completa</option><option value="ENCAMINHAR">Desviado</option><option value="REDUZIDA">Página segura</option></select></div>
          <div className="field"><label htmlFor="action">O que aconteceu com a visita</label>
            <select id="action" name="action" defaultValue={action}><option value="">tudo</option><option value="served">página entregue</option><option value="redirected">desviada</option><option value="blocked">bloqueada</option><option value="rate_limited">freada</option><option value="reduced">mandada para a página segura</option></select></div>
          <div className="field"><label htmlFor="host">Endereço do site</label><input id="host" name="host" type="text" defaultValue={one(sp['host'])} /></div>
          <div className="field"><label htmlFor="fp">Código do visitante</label><input id="fp" name="fp" type="text" defaultValue={one(sp['fp'])} /></div>
          <div className="field"><label htmlFor="reason">Código do motivo</label><input id="reason" name="reason" type="text" placeholder="ledger_error, rule…" defaultValue={one(sp['reason'])} /></div>
          <div className="field"><label htmlFor="rcid">Código de rastreio (rcid)</label><input id="rcid" name="rcid" type="text" defaultValue={one(sp['rcid'])} /></div>
          {one(sp['live']) === '1' && <input type="hidden" name="live" value="1" />}
          <button type="submit">Filtrar</button>
        </div>
      </form>

      <div className="card" style={{ padding: 0 }}>
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Quando</th><th>Decisão</th><th>O que houve</th><th>Página visitada</th><th>País · rede</th><th>Chance de robô</th><th>Por quê</th><th /></tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={8} className="muted">Nenhuma visita com esses filtros.</td></tr>}
              {rows.map((r) => (
                <tr key={`${r.request_id}`}>
                  <td className="mono">{fmtDate(r.ts)}</td>
                  <td><Badge kind={r.decision}>{DECISION_LABEL[r.decision] ?? r.decision}</Badge>{r.reason === 'preview' && <> <Badge kind="draft">visão de teste</Badge></>}</td>
                  <td><Badge kind={r.action}>{EDGE_ACTION_LABEL[r.action] ?? r.action}</Badge></td>
                  <td className="mono">{r.host}<span className="muted">{r.path}</span></td>
                  <td className="mono">{r.country ?? '—'} · {r.asn ?? '—'}</td>
                  <td>{r.score}</td>
                  <td>
                    <details>
                      <summary>{reasonLabel(r.reason)}</summary>
                      <pre style={{ marginTop: 6 }}>{JSON.stringify({ regra: r.rule, motivo: r.reason, origem: r.origin, politica: r.policy_action, visitante: r.fp, rcid: r.rcid, pistas: r.signals }, null, 2)}</pre>
                    </details>
                  </td>
                  <td><Link href={`/log/${encodeURIComponent(r.request_id)}`}>ver detalhes</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
