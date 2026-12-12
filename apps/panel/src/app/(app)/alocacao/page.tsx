import { TRAFFIC_ORIGINS } from '@desvio/core';
import { getSettings, overviewTotals } from '@desvio/db';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { PctSlider } from '@/components/PctSlider';
import { PageHead, Stat, Help, fmtInt } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { resetBucketsAction, saveAllocation, saveOriginPct } from './actions';

export const metadata = { title: 'Quanto desviar' };
export const dynamic = 'force-dynamic';

const DEFAULTS: { paused: boolean; globalPct: number; epoch: number; hourlyCap: number; ttlSec: number; originPct?: Record<string, number> } = { paused: false, globalPct: 0, epoch: 1, hourlyCap: 1000, ttlSec: 86400 };
const ORIGIN_LABEL: Record<string, string> = { meta: 'Meta (Facebook e Instagram)', google: 'Google', tiktok: 'TikTok', outros: 'Outras origens' };

export default async function AllocationPage() {
  const user = await requireUser();
  const readOnly = user.role !== 'admin';
  const q = sql();
  const a = { ...DEFAULTS, ...((await getSettings(q))['allocation'] as Partial<typeof DEFAULTS> | undefined) };
  const hourStart = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
  const hour = await overviewTotals(q, hourStart, new Date(hourStart.getTime() + 3_600_000));

  return (
    <>
      <PageHead title="Quanto desviar" sub="De cada 100 visitantes que estão em cópias do seu site, quantos você quer trazer de volta." />
      <Help>
        <p>Você escolhe uma porcentagem. Exemplo: <b>20%</b> significa que 2 a cada 10 visitantes de cópias são mandados para a sua página de recuperação, e os outros 8 continuam onde estão.</p>
        <p>A primeira visita de qualquer pessoa nunca é desviada, mesmo a 100%. Cada visitante cai sempre do mesmo lado: quem foi sorteado para ser desviado continua sendo, até você sortear de novo.</p>
        <p><b>Dica:</b> comece com 0%, publique, confira em <b>Visitas em tempo real</b> e suba aos poucos. As mudanças só valem depois de <b>Publicar</b>.</p>
      </Help>
      {a.globalPct === 0 && !a.paused && (
        <div className="banner err" role="alert" data-testid="zero-pct">
          <span><b>Com 0%, ninguém volta.</b> Nenhum visitante de cópia é mandado de volta pelo desvio automático. Suba a porcentagem abaixo, salve e clique em Publicar. (Regras de encaminhar ou redirecionar continuam valendo.)</span>
        </div>
      )}
      <div className="cards">
        <Stat label="Desvio geral" value={`${a.globalPct}%`} hint={a.paused ? 'PAUSADO: ninguém é desviado' : 'ligado'} />
        <Stat label="Valendo agora" value={a.paused ? '0%' : `${a.globalPct}%`} hint="vale o menor entre o geral e o da origem" />
        <Stat label="Desviados nesta hora" value={fmtInt(hour.redirected)} hint={`máximo de ${fmtInt(a.hourlyCap)} por hora`} />
        <Stat label="Sorteios feitos" value={a.epoch} hint="aumenta cada vez que você sorteia de novo" />
      </div>

      <div className="card">
        <h2>Porcentagem geral</h2>
        <p className="muted">Arraste a barra ou digite o número. Este é o <b>único controle de porcentagem</b>: ele vale para o edge na hora de publicar e também é o valor gravado no código das cópias.</p>
        <p className="hint">Cópias que já pegaram o código só recebem o novo valor quando você reinstalar o código (em Meus sites e código).</p>
        <ActionForm action={saveAllocation}>
          <PctSlider name="globalPct" initial={a.globalPct} disabled={readOnly} />
          <div className="field">
            <label>
              <input type="checkbox" name="paused" defaultChecked={a.paused} disabled={readOnly} /> Pausar: ninguém é desviado (botão de emergência)
            </label>
          </div>
          {!readOnly && <SubmitButton>Salvar</SubmitButton>}
        </ActionForm>
      </div>

      <div className="grid2">
        <div className="card">
          <h2>Porcentagem por origem do anúncio</h2>
          <p className="muted">
            Opcional. Use se quiser desviar menos gente de uma origem específica (o sistema reconhece pelo link do anúncio).
            Vale sempre o <b>menor</b> entre o geral e o da origem. Deixe vazio para usar só o geral.
          </p>
          <ActionForm action={saveOriginPct}>
            {TRAFFIC_ORIGINS.map((o) => (
              <div className="field" key={o}>
                <label htmlFor={`o-${o}`}>{ORIGIN_LABEL[o]}</label>
                <input id={`o-${o}`} name={o} type="number" min={0} max={100} step="any" defaultValue={a.originPct?.[o] ?? ''} placeholder="igual ao geral" disabled={readOnly} />
                <small className="muted">valendo: {a.paused ? 0 : Math.min(a.globalPct, a.originPct?.[o] ?? 100)}%</small>
              </div>
            ))}
            {!readOnly && <SubmitButton>Salvar</SubmitButton>}
          </ActionForm>
        </div>
        <div className="card">
          <h2>Sortear os visitantes de novo</h2>
          <p className="muted">Cada visitante já tem seu lado (desviado ou não). Este botão sorteia tudo de novo: quem estava fora pode entrar e quem estava dentro pode sair. Não apaga nada do histórico.</p>
          {!readOnly && (
            <ActionForm action={resetBucketsAction}>
              <SubmitButton variant="danger" confirm="Sortear de novo o lado de todos os visitantes?">Sortear de novo</SubmitButton>
            </ActionForm>
          )}
        </div>
      </div>
    </>
  );
}
