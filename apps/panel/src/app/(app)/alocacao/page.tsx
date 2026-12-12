import { TRAFFIC_ORIGINS } from '@desvio/core';
import { getSettings, overviewTotals } from '@desvio/db';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { PctSlider } from '@/components/PctSlider';
import { PageHead, Stat, fmtInt } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { resetBucketsAction, saveAllocation, saveOriginPct } from './actions';

export const metadata = { title: 'Alocação' };
export const dynamic = 'force-dynamic';

const DEFAULTS: { paused: boolean; globalPct: number; epoch: number; hourlyCap: number; ttlSec: number; originPct?: Record<string, number> } = { paused: false, globalPct: 0, epoch: 1, hourlyCap: 1000, ttlSec: 86400 };
const ORIGIN_LABEL: Record<string, string> = { meta: 'Meta (fbclid, utm_source fb/ig)', google: 'Google (gclid)', tiktok: 'TikTok (ttclid)', outros: 'Outros' };

export default async function AllocationPage() {
  const user = await requireUser();
  const readOnly = user.role !== 'admin';
  const q = sql();
  const a = { ...DEFAULTS, ...((await getSettings(q))['allocation'] as Partial<typeof DEFAULTS> | undefined) };
  const hourStart = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
  const hour = await overviewTotals(q, hourStart, new Date(hourStart.getTime() + 3_600_000));

  return (
    <>
      <PageHead title="Alocação" sub="Quanto do tráfego de clone que volta ao seu domínio, a partir do segundo hit de cada visitante." />
      <div className="cards">
        <Stat label="Percentual global" value={`${a.globalPct}%`} hint={a.paused ? 'PAUSADO: tudo recebe a página completa' : 'ativo'} />
        <Stat label="Valor efetivo" value={a.paused ? '0%' : `${a.globalPct}%`} hint="menor entre global e origem (veja Por origem)" />
        <Stat label="Encaminhadas nesta hora" value={fmtInt(hour.redirected)} hint={`teto de ${fmtInt(a.hourlyCap)}/h por origem`} />
        <Stat label="Época dos buckets" value={a.epoch} hint="sobe a cada reset" />
      </div>

      <div className="card">
        <h2>Percentual global</h2>
        <p className="muted">
          O primeiro hit de qualquer fingerprint é sempre a página completa, mesmo a 100%. O lado de cada visitante é fixo (bucket estável) até um reset.
        </p>
        <ActionForm action={saveAllocation}>
          <PctSlider name="globalPct" initial={a.globalPct} disabled={readOnly} />
          <div className="field">
            <label>
              <input type="checkbox" name="paused" defaultChecked={a.paused} disabled={readOnly} /> Pausar alocação (ninguém é encaminhado)
            </label>
          </div>
          {!readOnly && <SubmitButton>Salvar</SubmitButton>}
        </ActionForm>
      </div>

      <div className="grid2">
        <div className="card">
          <h2>Por origem</h2>
          <p className="muted">
            Origem do tráfego pelos parâmetros da URL (fbclid, gclid, ttclid, utm_source). Vale o <b>menor</b> entre o global e o da origem; vazio = só o global.
            O teto por hora continua um só.
          </p>
          <ActionForm action={saveOriginPct}>
            {TRAFFIC_ORIGINS.map((o) => (
              <div className="field" key={o}>
                <label htmlFor={`o-${o}`}>{ORIGIN_LABEL[o]}</label>
                <input id={`o-${o}`} name={o} type="number" min={0} max={100} step="any" defaultValue={a.originPct?.[o] ?? ''} placeholder="só o global" disabled={readOnly} />
                <small className="muted">efetivo: {a.paused ? 0 : Math.min(a.globalPct, a.originPct?.[o] ?? 100)}%</small>
              </div>
            ))}
            {!readOnly && <SubmitButton>Salvar por origem</SubmitButton>}
          </ActionForm>
        </div>
        <div className="card">
          <h2>Reset de buckets</h2>
          <p className="muted">Sorteia de novo o lado de todos os fingerprints. Quem estava fora da alocação pode entrar e vice-versa. Não apaga o ledger.</p>
          {!readOnly && (
            <ActionForm action={resetBucketsAction}>
              <SubmitButton variant="danger" confirm="Redistribuir os buckets de todos os visitantes?">Resetar buckets</SubmitButton>
            </ActionForm>
          )}
        </div>
      </div>
    </>
  );
}
