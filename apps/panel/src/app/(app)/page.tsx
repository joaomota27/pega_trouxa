import Link from 'next/link';
import { beaconTotals, cloneInventory, getSettings, ledgerHealth, listDomains, overviewByHour, overviewTotals, pendingChanges, recoveredTotals } from '@desvio/db';
import { Stat, PageHead, Help, fmtDate, fmtInt } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';

export const metadata = { title: 'Início' };
export const dynamic = 'force-dynamic';

const HOUR = 3_600_000;

export default async function OverviewPage() {
  await requireUser();
  const q = sql();
  const to = new Date(Math.ceil(Date.now() / HOUR) * HOUR);
  const from = new Date(to.getTime() - 24 * HOUR);
  const [totals, beacons, series, clones, recovered, ledger, domains, settings, pend] = await Promise.all([
    overviewTotals(q, from, to),
    beaconTotals(q, from, to),
    overviewByHour(q, from, to),
    cloneInventory(q, from),
    recoveredTotals(q, from, to),
    ledgerHealth(q),
    listDomains(q),
    getSettings(q),
    pendingChanges(q),
  ]);

  const alloc = (settings['allocation'] ?? {}) as { globalPct?: number };
  const steps: Array<{ done: boolean; what: string; why: string; href: string; cta: string }> = [
    { done: domains.some((d) => d.kind === 'own'), what: 'Cadastre o seu site', why: 'Diga ao sistema quais endereços são seus. Quem abrir a página em qualquer outro endereço é tratado como cópia.', href: '/dominios', cta: 'Cadastrar site' },
    { done: typeof settings['recoveryUrl'] === 'string' && settings['recoveryUrl'] !== '', what: 'Diga para onde mandar quem estiver numa cópia', why: 'É a página que recebe de volta os visitantes que estão em cópias do seu site.', href: '/dominios', cta: 'Definir página' },
    { done: pend.activeVersion !== null, what: 'Publique', why: 'Nada vale no ar enquanto você não publicar. É o botão que liga tudo.', href: '/publicar', cta: 'Publicar' },
    { done: beacons.beacons > 0, what: 'Cole o código nas suas páginas', why: 'O código vai dentro da página e avisa quando alguém abre uma cópia. Marcamos como feito quando o primeiro aviso chegar.', href: '/dominios', cta: 'Pegar o código' },
    { done: (alloc.globalPct ?? 0) > 0, what: 'Escolha quanto desviar', why: 'Começa em 0%: ninguém é desviado ainda. Suba aos poucos.', href: '/alocacao', cta: 'Escolher' },
  ];
  const left = steps.filter((x) => !x.done).length;
  const doneSteps = steps.length - left;
  const donePct = Math.round((doneSteps / steps.length) * 100);

  const byHour = new Map(series.map((r) => [new Date(r.hour).getTime(), r]));
  const buckets = Array.from({ length: 24 }, (_, i) => {
    const t = from.getTime() + i * HOUR;
    return { t, row: byHour.get(t) };
  });
  const max = Math.max(1, ...buckets.map((b) => b.row?.requests ?? 0));
  const pct = (n: number, d: number) => (d === 0 ? '0%' : `${Math.round((n / d) * 100)}%`);

  return (
    <>
      <PageHead eyebrow="Visão geral" title="Início" sub="Resumo das últimas 24 horas, horário de Brasília." />

      <div className="quicklinks" aria-label="Atalhos">
        <Link className="quick" href="/cloakers"><b>Campanhas</b><span>Criar e acompanhar links de anúncio</span></Link>
        <Link className="quick" href="/publicar"><b>Publicar</b><span>Colocar as mudanças no ar</span></Link>
        <Link className="quick" href="/alocacao"><b>Quanto desviar</b><span>Escolher a porcentagem</span></Link>
        <Link className="quick" href="/log"><b>Visitas</b><span>Ver o que está acontecendo agora</span></Link>
      </div>

      <Help title="O que este painel faz?">
        <p>
          Às vezes alguém copia a sua página e a coloca em outro endereço. Este sistema percebe quando isso acontece e traz de volta uma parte desses visitantes para o seu site de verdade.
        </p>
        <p>
          Os robôs dos anúncios (Meta, Google, TikTok) sempre veem a sua página completa. O sistema nunca esconde nada deles.
        </p>
      </Help>

      <section className={`card start-card${left === 0 ? ' complete' : ''}`}>
        <div className="card-head">
          <h2>{left === 0 ? 'Tudo configurado' : `Comece aqui: faltam ${left} passo(s)`}</h2>
          <span className="progress-label">{doneSteps} de {steps.length} passos</span>
        </div>
        <div className="progress" role="progressbar" aria-valuenow={donePct} aria-valuemin={0} aria-valuemax={100} aria-label="Passos concluídos">
          <span style={{ width: `${donePct}%` }} />
        </div>
        <ol className="todo">
          {steps.map((x, i) => (
            <li key={x.what} className={x.done ? 'done' : ''}>
              <span className="dot" aria-hidden>{x.done ? '✓' : i + 1}</span>
              <div>
                <div className="what">{x.what}</div>
                {!x.done && <div className="why">{x.why} <Link href={x.href}>{x.cta} →</Link></div>}
              </div>
            </li>
          ))}
        </ol>
      </section>

      {ledger.alert && (
        <div className="banner err" role="alert" data-testid="ledger-alert">
          <span>
            <b>A memória de visitantes está falhando:</b> {ledger.errors} de {ledger.total} visitas ({(ledger.rate * 100).toFixed(1)}%) receberam a página completa
            por segurança nos últimos {ledger.windowMin} min. Enquanto durar, ninguém é desviado. Confira a conta do Upstash e veja{' '}
            <a href="/log?reason=ledger_error">as visitas afetadas</a>.
          </span>
        </div>
      )}

      <section className="card statgroup">
        <div className="card-head"><h2>Movimento</h2><span className="muted card-note">Quem visitou e quantos voltaram</span></div>
        <div className="statgrid">
          <Stat label="Visitas" value={fmtInt(totals.requests)} hint={`${fmtInt(totals.clone)} em cópias do seu site`} />
          <Stat label="Pessoas diferentes" value={fmtInt(totals.visitors)} hint="visitantes únicos" />
          <Stat label="Desviados" value={fmtInt(totals.redirected)} hint={`${pct(totals.redirected, totals.requests)} das visitas foram mandadas de volta`} />
          <Stat label="Recuperados" value={fmtInt(recovered.recovered)} hint={`visitantes de cópias que chegaram ao seu site (${fmtInt(recovered.arrivals)} chegadas)`} />
        </div>
      </section>

      <section className="card statgroup">
        <div className="card-head"><h2>Proteção e robôs</h2><span className="muted card-note">O que o sistema barrou ou mandou para a página segura</span></div>
        <div className="statgrid">
          <Stat label="Cópias detectadas" value={fmtInt(beacons.hosts)} hint={`${fmtInt(beacons.beacons)} aviso(s) do código · ${fmtInt(beacons.stale)} de versão antiga`} />
          <Stat label="Chance média de robô" value={totals.avg_score.toFixed(1)} hint="de 0 (pessoa) a 100 (robô)" />
          <Stat label="Robôs de IA barrados" value={fmtInt(totals.blocked)} />
          <Stat label="Acessos freados" value={fmtInt(totals.rate_limited)} hint="quem parecia robô e passou do limite" />
          <Stat label="Página segura" value={fmtInt(totals.reduced)} hint="visitas mandadas para a página segura" />
          <Stat label="Falhas da memória" value={ledger.total === 0 ? '—' : `${(ledger.rate * 100).toFixed(1)}%`} hint={`${fmtInt(ledger.errors)} falha(s) em ${fmtInt(ledger.total)} visitas (${ledger.windowMin} min)`} />
        </div>
      </section>

      <div className="card">
        <h2>Visitas por hora</h2>
        <div className="bars" role="img" aria-label="Visitas por hora nas últimas 24 horas">
          {buckets.map(({ t, row }) => {
            const total = row?.requests ?? 0;
            const redirected = row?.redirected ?? 0;
            return (
              <div key={t} title={`${fmtDate(new Date(t))}: ${total} visitas, ${redirected} desviadas`}>
                <span className="r" style={{ height: `${(redirected / max) * 100}%` }} />
                <span style={{ height: `${((total - redirected) / max) * 100}%` }} />
              </div>
            );
          })}
        </div>
        <div className="legend">
          <span><i style={{ background: '#2f7d4c' }} />página completa, bloqueadas e freadas</span>
          <span><i style={{ background: 'var(--warn)' }} />desviadas</span>
          <span className="mono" style={{ marginLeft: 'auto' }}>pico: {fmtInt(max)} visitas/h</span>
        </div>
      </div>

      <div className="card">
        <h2>Cópias do seu site encontradas</h2>
        {clones.length === 0 ? (
          <p className="muted">Nenhuma cópia detectada nas últimas 24 horas. Isso é bom, ou o código ainda não foi colado nas suas páginas.</p>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>Endereço da cópia</th><th>Avisos</th><th>Visitantes</th><th>Código antigo</th><th>Primeira vez</th><th>Última vez</th></tr>
              </thead>
              <tbody>
                {clones.slice(0, 10).map((c) => (
                  <tr key={c.host}>
                    <td className="mono">{c.host}</td>
                    <td>{fmtInt(c.beacons)}</td>
                    <td>{fmtInt(c.visitors)}</td>
                    <td>{fmtInt(c.stale_beacons)}</td>
                    <td>{fmtDate(c.first_seen)}</td>
                    <td>{fmtDate(c.last_seen)}</td>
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
