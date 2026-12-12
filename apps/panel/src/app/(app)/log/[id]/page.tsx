import { byRcid, getReplayRow } from '@desvio/db';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Badge, PageHead, fmtDate } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { DECISION_LABEL, reasonLabel } from '@/lib/words';
import { replayAction } from './actions';

export const metadata = { title: 'Detalhe da visita' };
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
      <PageHead title="Detalhe da visita" sub={`${r.requestId} · ${fmtDate(r.ts)}`}>
        <Link href="/log" className="btn">Voltar às visitas</Link>
      </PageHead>
      <div className="card">
        <div className="row" style={{ alignItems: 'center' }}>
          <Badge kind={r.decision}>{DECISION_LABEL[r.decision] ?? r.decision}</Badge>
          <Badge kind={r.policy.action}>robô: {r.policy.action}</Badge>
          {r.reason === 'preview' && <Badge kind="draft">visão de teste</Badge>}
          <span>{reasonLabel(r.reason)}</span>
          <span className="muted">chance de robô {r.score} · {r.origin === 'own' ? 'seu site' : 'cópia'} · versão no ar {r.configVersion}</span>
        </div>
        {r.location && <p className="mono" style={{ marginTop: 12 }}>→ {r.location}</p>}
        <ActionForm action={replayAction}>
          <input type="hidden" name="id" value={r.requestId} />
          <div style={{ marginTop: 12 }}><SubmitButton variant="plain">Refazer a decisão para conferir</SubmitButton></div>
        </ActionForm>
      </div>
      <div className="grid2">
        <div className="card"><h2>Dados técnicos da decisão</h2><pre>{JSON.stringify({ signals: r.signals, bucket: r.bucket, effectivePct: r.effectivePct, ledger: r.obs, reason: r.reason }, null, 2)}</pre></div>
        <div className="card"><h2>Dados recebidos na visita</h2><pre>{JSON.stringify(input, null, 2)}</pre></div>
      </div>
      {joined && (
        <div className="card">
          <h2>Mesma jornada (rcid {r.rcid})</h2>
          <p className="muted">{joined.decisions.length} visita(s) e {joined.beacons.length} aviso(s) do código têm este mesmo código de rastreio.</p>
          {joined.beacons.length > 0 && <pre>{JSON.stringify(joined.beacons, null, 2)}</pre>}
        </div>
      )}
    </>
  );
}
