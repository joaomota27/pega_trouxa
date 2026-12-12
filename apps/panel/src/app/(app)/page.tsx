import { beaconTotals, cloneInventory, ledgerHealth, overviewByHour, overviewTotals, recoveredTotals } from '@desvio/db';
import { Stat, PageHead, fmtDate, fmtInt } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';

export const metadata = { title: 'Visão geral' };
export const dynamic = 'force-dynamic';

const HOUR = 3_600_000;

export default async function OverviewPage() {
  await requireUser();
  const q = sql();
  const to = new Date(Math.ceil(Date.now() / HOUR) * HOUR);
  const from = new Date(to.getTime() - 24 * HOUR);
  const [totals, beacons, series, clones, recovered, ledger] = await Promise.all([
    overviewTotals(q, from, to),
    beaconTotals(q, from, to),
    overviewByHour(q, from, to),
    cloneInventory(q, from),
    recoveredTotals(q, from, to),
    ledgerHealth(q),
  ]);

  const byHour = new Map(series.map((r) => [new Date(r.hour).getTime(), r]));
  const buckets = Array.from({ length: 24 }, (_, i) => {
    const t = from.getTime() + i * HOUR;
    return { t, row: byHour.get(t) };
  });
  const max = Math.max(1, ...buckets.map((b) => b.row?.requests ?? 0));
  const pct = (n: number, d: number) => (d === 0 ? '0%' : `${Math.round((n / d) * 100)}%`);

  return (
    <>
      <PageHead title="Visão geral" sub="Últimas 24 horas, horário de Brasília." />
      {ledger.alert && (
        <div className="banner err" role="alert" data-testid="ledger-alert">
          <span>
            <b>Ledger instável:</b> {ledger.errors} de {ledger.total} decisões ({(ledger.rate * 100).toFixed(1)}%) abriram para a página completa por
            falha do ledger nos últimos {ledger.windowMin} min (limiar 1%). Enquanto durar, a alocação e o 1º hit não funcionam e nada é encaminhado.
            Confira o Upstash e o filtro <a href="/log?reason=ledger_error">ledger_error</a> no log.
          </span>
        </div>
      )}
      <div className="cards">
        <Stat label="Requisições" value={fmtInt(totals.requests)} hint={`${fmtInt(totals.clone)} vindas de clone`} />
        <Stat label="Visitantes" value={fmtInt(totals.visitors)} hint="fingerprints distintos" />
        <Stat label="Score médio" value={totals.avg_score.toFixed(1)} hint="0 a 100" />
        <Stat label="Encaminhadas" value={fmtInt(totals.redirected)} hint={`${pct(totals.redirected, totals.requests)} das requisições`} />
        <Stat label="Bloqueadas (IA)" value={fmtInt(totals.blocked)} />
        <Stat label="Rate limit" value={fmtInt(totals.rate_limited)} />
        <Stat label="Beacons de clone" value={fmtInt(beacons.beacons)} hint={`${fmtInt(beacons.hosts)} domínio(s) · ${fmtInt(beacons.stale)} de snippet antigo`} />
        <Stat label="Recuperados do clone" value={fmtInt(recovered.recovered)} hint={`rcid distinto com beacon de redirect · ${fmtInt(recovered.arrivals)} chegadas brutas`} />
        <Stat label={`Ledger (${ledger.windowMin} min)`} value={ledger.total === 0 ? '—' : `${(ledger.rate * 100).toFixed(1)}%`} hint={`${fmtInt(ledger.errors)} falha(s) em ${fmtInt(ledger.total)} decisões`} />
        <Stat label="Variante reduzida" value={fmtInt(totals.reduced)} hint="servida pela origem; REDUZIDA com 'servida' no log = origem sem variante" />
      </div>

      <div className="card">
        <h2>Requisições por hora</h2>
        <div className="bars" role="img" aria-label="Requisições por hora nas últimas 24 horas">
          {buckets.map(({ t, row }) => {
            const total = row?.requests ?? 0;
            const redirected = row?.redirected ?? 0;
            return (
              <div key={t} title={`${fmtDate(new Date(t))}: ${total} req, ${redirected} encaminhadas`}>
                <span className="r" style={{ height: `${(redirected / max) * 100}%` }} />
                <span style={{ height: `${((total - redirected) / max) * 100}%` }} />
              </div>
            );
          })}
        </div>
        <div className="legend">
          <span><i style={{ background: '#2e6f65' }} />servidas, bloqueadas e limitadas</span>
          <span><i style={{ background: 'var(--warn)' }} />encaminhadas</span>
          <span className="mono" style={{ marginLeft: 'auto' }}>pico: {fmtInt(max)} req/h</span>
        </div>
      </div>

      <div className="card">
        <h2>Clones detectados</h2>
        {clones.length === 0 ? (
          <p className="muted">Nenhum beacon de clone nas últimas 24 horas.</p>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>Domínio</th><th>Beacons</th><th>Visitantes</th><th>Snippet antigo</th><th>Primeiro</th><th>Último</th></tr>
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
