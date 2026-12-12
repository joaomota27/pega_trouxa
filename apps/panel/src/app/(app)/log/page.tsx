import { listDecisions, type DecisionFilter } from '@desvio/db';
import Link from 'next/link';
import { LiveToggle } from '@/components/LiveToggle';
import { Badge, PageHead, fmtDate } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';

export const metadata = { title: 'Log ao vivo' };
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
      <PageHead title="Log ao vivo" sub="Uma linha por decisão do edge, a mais nova primeiro.">
        <LiveToggle />
      </PageHead>

      <form method="get" className="card">
        <div className="row">
          <div className="field"><label htmlFor="decision">Decisão</label>
            <select id="decision" name="decision" defaultValue={decision}><option value="">todas</option><option>COMPLETA</option><option>ENCAMINHAR</option><option>REDUZIDA</option></select></div>
          <div className="field"><label htmlFor="action">O que o edge fez</label>
            <select id="action" name="action" defaultValue={action}><option value="">tudo</option><option value="served">servida</option><option value="redirected">encaminhada</option><option value="blocked">bloqueada</option><option value="rate_limited">rate limit</option><option value="reduced">variante servida</option></select></div>
          <div className="field"><label htmlFor="host">Host</label><input id="host" name="host" type="text" defaultValue={one(sp['host'])} /></div>
          <div className="field"><label htmlFor="fp">Fingerprint</label><input id="fp" name="fp" type="text" defaultValue={one(sp['fp'])} /></div>
          <div className="field"><label htmlFor="reason">Motivo</label><input id="reason" name="reason" type="text" placeholder="ledger_error, rule…" defaultValue={one(sp['reason'])} /></div>
          <div className="field"><label htmlFor="rcid">rcid</label><input id="rcid" name="rcid" type="text" defaultValue={one(sp['rcid'])} /></div>
          {one(sp['live']) === '1' && <input type="hidden" name="live" value="1" />}
          <button type="submit">Filtrar</button>
        </div>
      </form>

      <div className="card" style={{ padding: 0 }}>
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Quando</th><th>Decisão</th><th>Edge</th><th>Host · caminho</th><th>País/ASN</th><th>Score</th><th>Motivo</th><th /></tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={8} className="muted">Nada com esses filtros.</td></tr>}
              {rows.map((r) => (
                <tr key={`${r.request_id}`}>
                  <td className="mono">{fmtDate(r.ts)}</td>
                  <td><Badge kind={r.decision} /></td>
                  <td><Badge kind={r.action}>{r.action === 'served' ? 'servida' : r.action === 'redirected' ? 'encaminhada' : r.action === 'blocked' ? 'bloqueada' : r.action === 'reduced' ? 'variante' : 'rate limit'}</Badge></td>
                  <td className="mono">{r.host}<span className="muted">{r.path}</span></td>
                  <td className="mono">{r.country ?? '—'} · {r.asn ?? '—'}</td>
                  <td>{r.score}</td>
                  <td>
                    <details>
                      <summary className="mono">{r.rule}</summary>
                      <pre style={{ marginTop: 6 }}>{JSON.stringify({ reason: r.reason, origin: r.origin, policy: r.policy_action, fp: r.fp, rcid: r.rcid, sinais: r.signals }, null, 2)}</pre>
                    </details>
                  </td>
                  <td><Link href={`/log/${encodeURIComponent(r.request_id)}`}>abrir</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
