import { byRcid, getReplayRow } from '@desvio/db';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Badge, PageHead, fmtDate } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { replayAction } from './actions';

export const metadata = { title: 'Decisão' };
export const dynamic = 'force-dynamic';

export default async function LogDetail({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await params;
  const q = sql();
  const row = await getReplayRow(q, decodeURIComponent(id));
  if (!row) notFound();
  const { record: r, input } = row;
  const joined = r.rcid ? await byRcid(q, r.rcid) : null;
  return (
    <>
      <PageHead title="Decisão" sub={`${r.requestId} · ${fmtDate(r.ts)}`}>
        <Link href="/log" className="btn">Voltar ao log</Link>
      </PageHead>
      <div className="card">
        <div className="row" style={{ alignItems: 'center' }}>
          <Badge kind={r.decision} />
          <Badge kind={r.policy.action}>política: {r.policy.action}</Badge>
          <span className="mono">{r.rule}</span>
          <span className="muted">score {r.score} · {r.origin} · config {r.configVersion}</span>
        </div>
        {r.location && <p className="mono" style={{ marginTop: 12 }}>→ {r.location}</p>}
        <ActionForm action={replayAction}>
          <input type="hidden" name="id" value={r.requestId} />
          <div style={{ marginTop: 12 }}><SubmitButton variant="plain">Reproduzir a decisão</SubmitButton></div>
        </ActionForm>
      </div>
      <div className="grid2">
        <div className="card"><h2>Sinais e estado do ledger</h2><pre>{JSON.stringify({ signals: r.signals, bucket: r.bucket, effectivePct: r.effectivePct, ledger: r.obs, reason: r.reason }, null, 2)}</pre></div>
        <div className="card"><h2>Entrada (replay)</h2><pre>{JSON.stringify(input, null, 2)}</pre></div>
      </div>
      {joined && (
        <div className="card">
          <h2>Mesmo rcid ({r.rcid})</h2>
          <p className="muted">{joined.decisions.length} decisão(ões) do edge e {joined.beacons.length} beacon(s) do snippet carregam este id.</p>
          {joined.beacons.length > 0 && <pre>{JSON.stringify(joined.beacons, null, 2)}</pre>}
        </div>
      )}
    </>
  );
}
