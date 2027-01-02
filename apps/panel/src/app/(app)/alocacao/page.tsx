import Link from 'next/link';
import { TRAFFIC_ORIGINS } from '@desvio/core';
import { getSettings, overviewTotals, pendingChanges } from '@desvio/db';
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
  const [settings, pending] = await Promise.all([getSettings(q), pendingChanges(q)]);
  const a = { ...DEFAULTS, ...(settings['allocation'] as Partial<typeof DEFAULTS> | undefined) };
  const hourStart = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
  const hour = await overviewTotals(q, hourStart, new Date(hourStart.getTime() + 3_600_000));
  const activePct = a.paused ? 0 : a.globalPct;
  const pctOk = activePct > 0;

  return (
    <>
      <PageHead eyebrow="Controle do tráfego" title="Quanto desviar" sub="De cada 100 pessoas que caem numa cópia do seu site, quantas você quer trazer de volta para a sua página." />

      <div className="card" style={{ marginBottom: 18 }}>
        <h2 style={{ marginTop: 0 }}>Para funcionar, siga estes passos</h2>
        <ol style={{ margin: 0, paddingLeft: 22, display: 'grid', gap: 8 }}>
          <li>
            <b>Cole o código na sua página de oferta.</b> Ele é o que avisa o sistema quando alguém está numa cópia do seu site.{' '}
            <Link href="/dominios">Pegar o código em Meus sites e código</Link>.
          </li>
          <li>
            <b>Escolha a porcentagem e salve.</b>{' '}
            {pctOk ? (
              <span style={{ color: 'var(--ok)' }}>Feito: hoje está em {activePct}%.</span>
            ) : (
              <span style={{ color: 'var(--bad)' }}>Falta: hoje está em 0%, então ninguém volta.</span>
            )}
          </li>
          <li>
            <b>Clique em Publicar.</b>{' '}
            {pending.error ? (
              <span style={{ color: 'var(--bad)' }}>Não deu para conferir o que está pendente agora.</span>
            ) : pending.pending ? (
              <span style={{ color: 'var(--bad)' }}>Falta: há mudanças ainda não publicadas. <Link href="/publicar">Revisar e publicar</Link>.</span>
            ) : (
              <span style={{ color: 'var(--ok)' }}>Feito: o que está salvo já está no ar.</span>
            )}
          </li>
        </ol>
      </div>

      <Help title="Como funciona (leia uma vez)">
        <p>
          Quando alguém copia a sua página e manda visitantes para a cópia, o código instalado na página avisa o sistema. A partir da segunda visita dessa pessoa,
          o sistema sorteia se ela volta para a sua página de recuperação ou continua na cópia, seguindo a porcentagem escolhida aqui.
        </p>
        <p>
          Exemplo: com <b>20%</b>, de cada 10 visitantes de cópias, 2 voltam para a sua página e 8 continuam onde estão. A <b>primeira visita</b> de qualquer pessoa
          nunca é desviada, mesmo a 100%. Cada visitante cai sempre do mesmo lado até você clicar em <b>Sortear de novo</b>.
        </p>
        <p>
          <b>Dica:</b> comece com uma porcentagem baixa, salve, clique em <b>Publicar</b> e acompanhe em <b>Visitas em tempo real</b>. Mudou alguma coisa? Só vale no ar depois de publicar.
        </p>
      </Help>
      {a.globalPct === 0 && !a.paused && (
        <div className="banner err" role="alert" data-testid="zero-pct">
          <span><b>Com 0%, ninguém volta.</b> Nenhum visitante de cópia é mandado de volta pelo desvio automático. Suba a porcentagem abaixo, salve e clique em Publicar. (Regras de encaminhar ou redirecionar continuam valendo.)</span>
        </div>
      )}
      <div className="cards">
        <Stat label="Porcentagem salva" value={`${a.globalPct}%`} hint={a.paused ? 'mas o desvio está pausado' : 'você escolheu este valor'} />
        <Stat label="Valendo agora" value={`${activePct}%`} hint={a.paused ? 'PAUSADO: ninguém é desviado' : 'vale o menor entre o geral e o da origem'} />
        <Stat label="Desviados nesta hora" value={fmtInt(hour.redirected)} hint={`máximo de ${fmtInt(a.hourlyCap)} por hora`} />
        <Stat label="Rodada do sorteio" value={fmtInt(a.epoch)} hint="muda quando você clica em Sortear de novo" />
      </div>

      <div className="card">
        <h2>Porcentagem geral</h2>
        <p className="muted">Arraste a barra ou use um atalho. O número ao lado mostra o que vai acontecer para cada 100 visitantes de cópias.</p>
        <ActionForm action={saveAllocation}>
          <PctSlider name="globalPct" initial={a.globalPct} disabled={readOnly} />
          <div className="field" style={{ marginTop: 12 }}>
            <label>
              <input type="checkbox" name="paused" defaultChecked={a.paused} disabled={readOnly} /> Pausar: ninguém é desviado (botão de emergência)
            </label>
          </div>
          {!readOnly && <SubmitButton>Salvar</SubmitButton>}
        </ActionForm>
        <p className="hint" style={{ marginTop: 10 }}>
          Cópias que já pegaram o código antigo só recebem o novo valor quando você instalar o código de novo em Meus sites e código.
        </p>
      </div>

      <div className="grid2">
        <div className="card">
          <h2>Porcentagem por origem do anúncio (opcional)</h2>
          <p className="muted">
            Quer desviar menos gente de uma origem específica? Preencha só as que quiser. Exemplo: geral em 50% e Meta em 10% faz quem vem do Meta ser desviado em 10%.
            Vale sempre o <b>menor</b> número entre o geral e o da origem. Em branco = igual ao geral.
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
          <p className="muted">
            Cada visitante já tem o seu lado: desviado (volta para a sua página) ou não (continua na cópia). Este botão sorteia todo mundo de novo: quem estava fora
            pode entrar e quem estava dentro pode sair. Não apaga nada do histórico.
          </p>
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
