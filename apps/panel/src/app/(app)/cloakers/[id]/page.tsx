import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  activeSnapshot,
  campaignClicks,
  campaignCodes,
  campaignDaily,
  campaignStats,
  getCampaign,
  getSettings,
  listDomains,
} from '@desvio/db';
import { CopyButton } from '@/components/CopyButton';
import { Badge, Help, PageHead, Stat, fmtDate, fmtInt } from '@/components/ui';
import { accountIdOf } from '@/lib/account';
import { dayShort, deviceLabel, lastNDays, refererHost } from '@/lib/cloak-view';
import { sql } from '@/lib/db';
import { publicEdgeUrl } from '@/lib/edge-url';
import { guardSnippet } from '@/lib/snippet-from-snapshot';
import { requireUser } from '@/lib/session';
import { cloakCodeLabel } from '@/lib/words';

export const metadata = { title: 'Cliques da campanha' };
export const dynamic = 'force-dynamic';

const DAYS = 7;

export default async function CampaignDetail({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const q = sql();
  const accountId = await accountIdOf(q, user.id);
  const campaign = await getCampaign(q, accountId, id);
  if (!campaign) notFound();

  const [stats, clicks, daily, codes, domains, snapshot, settings] = await Promise.all([
    campaignStats(q, accountId),
    campaignClicks(q, accountId, id, 50),
    campaignDaily(q, accountId, id, DAYS),
    campaignCodes(q, accountId, id),
    listDomains(q),
    activeSnapshot(q),
    getSettings(q),
  ]);

  const st = stats.find((s) => s.campaign_id === id);
  const total = st?.total ?? 0;
  const offer = st?.offer ?? 0;
  const safe = st?.safe ?? 0;
  const domain = campaign.domain_id ? domains.find((d) => d.id === campaign.domain_id) : undefined;
  const edge = publicEdgeUrl(settings) ?? undefined;
  const edgeBase = edge ? new URL(edge).origin : null;
  const ownLink = domain ? `https://${domain.host}/go/${campaign.slug}` : null;
  const link = ownLink ?? (edgeBase ? `${edgeBase}/go/${campaign.slug}` : null);
  const ownHosts = snapshot ? [...snapshot.ownHosts, ...(snapshot.safeHosts ?? [])] : domains.filter((d) => d.kind === 'own').map((d) => d.host);
  const guard = guardSnippet(edge, campaign.slug, snapshot?.snippetCurrentVersion ?? 1, ownHosts);

  const byDay = new Map(daily.map((r) => [r.day, r]));
  const days = lastNDays(DAYS).map((key) => ({ key, ...(byDay.get(key) ?? { total: 0, offer: 0, safe: 0 }) }));
  const max = Math.max(1, ...days.map((d) => d.total));
  const pct = (n: number, d: number) => (d === 0 ? '0%' : `${Math.round((n / d) * 100)}%`);
  const pageTotal = codes.reduce((a, r) => a + r.total, 0);

  return (
    <>
      <PageHead eyebrow="Campanha" title={campaign.name} sub={`/go/${campaign.slug} · ${campaign.platform} · ${fmtDate(campaign.updated_at)}`}>
        <Link href="/cloakers" className="btn">← Campanhas</Link>
      </PageHead>

      <Help title="Como ler esta tela" open>
        <p>
          Cada pessoa que clica no link do anúncio vira uma linha em <b>Últimos cliques</b>. <b>Oferta</b> é quem viu a sua página de venda; <b>página segura</b> é
          quem foi mandado para o outro endereço (revisor, robô ou filtro). A tabela de motivos diz exatamente por que cada grupo foi para um lado.
        </p>
        <p>
          <b>Teste seu próprio link</b> com <code>?__v=1</code> (botão abaixo): ele aparece aqui marcado como teste e não entra nos números. Sem isso, os seus
          acessos contam como cliques de verdade.
        </p>
      </Help>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h2 style={{ marginBottom: 4 }}>
              {campaign.name}{' '}
              <Badge kind={campaign.status === 'active' ? 'active' : campaign.status === 'paused' ? 'redirected' : 'draft'}>
                {campaign.status === 'active' ? 'ativa' : campaign.status === 'paused' ? 'pausada' : campaign.status === 'archived' ? 'arquivada' : 'rascunho'}
              </Badge>
            </h2>
            {link ? (
              <>
                <p style={{ margin: 0 }}>
                  {ownLink ? 'Link do anúncio: ' : 'Link do anúncio (endereço do Worker): '}
                  <a href={link} target="_blank" rel="noopener noreferrer" className="mono">{link}</a>
                </p>
                {!ownLink && (
                  <p className="muted" style={{ margin: '4px 0 0' }}>
                    Use este link no anúncio. Ele funciona sem domínio escolhido. Para usar um endereço seu, edite a campanha e escolha o site.
                  </p>
                )}
              </>
            ) : (
              <p className="muted" style={{ margin: 0 }}>Sem domínio e sem endereço do Worker configurado: o link /go ainda não tem endereço público.</p>
            )}
          </div>
          {link && (
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <CopyButton value={link} label="Copiar link" />
              <a className="btn small" href={`${link}?__v=1&utm_source=teste`} target="_blank" rel="noopener noreferrer" title="Abre como teste: não entra nos números">
                Testar link
              </a>
            </div>
          )}
        </div>
        <p className="muted" style={{ margin: '10px 0 0' }}>
          Oferta: <span className="mono">{campaign.offer_url}</span>
          <br />
          Página segura: <span className="mono">{campaign.safe_url}</span>
        </p>
        <details className="adv">
          <summary>Código do guard de clone (para colar na página de oferta)</summary>
          {guard.ok ? (
            <>
              <p className="muted" style={{ marginTop: 8 }}>{guard.bytes} bytes · campanha <span className="mono">{campaign.slug}</span></p>
              <textarea readOnly rows={4} value={guard.tag} aria-label={`Código do guard de clone da campanha ${campaign.slug}`} />
              <div style={{ marginTop: 8 }}><CopyButton value={guard.tag} label="Copiar código" /></div>
            </>
          ) : (
            <div className="banner info" style={{ marginTop: 8 }}><span>{guard.error}</span></div>
          )}
        </details>
      </div>

      <div className="cards">
        <Stat label="Cliques totais" value={fmtInt(total)} hint="sem contar testes" />
        <Stat label="Últimas 24h" value={fmtInt(st?.last24 ?? 0)} />
        <Stat label="Foram para a oferta" value={fmtInt(offer)} hint={`${pct(offer, total)} dos cliques`} />
        <Stat label="Foram para a página segura" value={fmtInt(safe)} hint={`${pct(safe, total)} dos cliques`} />
      </div>

      <div className="card">
        <h2>Cliques nos últimos {DAYS} dias</h2>
        {pageTotal === 0 && days.every((d) => d.total === 0) ? (
          <p className="muted">Ainda não há cliques registrados. Divulgue o link do anúncio ou use o botão <b>Testar link</b> para conferir.</p>
        ) : (
          <>
            <div className="bars" role="img" aria-label={`Cliques por dia nos últimos ${DAYS} dias`}>
              {days.map((d) => (
                <div key={d.key} title={`${dayShort(d.key)}: ${d.total} clique(s), ${d.offer} oferta, ${d.safe} página segura`}>
                  <span style={{ height: `${(d.safe / max) * 100}%` }} />
                  <span className="r" style={{ height: `${(d.offer / max) * 100}%` }} />
                </div>
              ))}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${DAYS}, 1fr)`, gap: 3, textAlign: 'center', fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
              {days.map((d) => <span key={d.key}>{dayShort(d.key)}</span>)}
            </div>
            <div className="legend">
              <span><i style={{ background: 'var(--warn)' }} />oferta</span>
              <span><i style={{ background: '#2e6f65' }} />página segura</span>
              <span className="mono" style={{ marginLeft: 'auto' }}>pico: {fmtInt(max)} clique(s)/dia</span>
            </div>
          </>
        )}
      </div>

      <div className="card">
        <h2>Por que cada clique foi para a oferta ou para a página segura</h2>
        {codes.length === 0 ? (
          <p className="muted">Sem cliques ainda para explicar.</p>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>Destino</th><th>Motivo</th><th>Cliques</th><th>%</th></tr>
              </thead>
              <tbody>
                {codes.map((r) => (
                  <tr key={`${r.delivered}-${r.code}`}>
                    <td><Badge kind={r.delivered === 'offer' ? 'active' : 'REDUZIDA'}>{r.delivered === 'offer' ? 'Oferta' : 'Página segura'}</Badge></td>
                    <td>{cloakCodeLabel(r.code)}</td>
                    <td>{fmtInt(r.total)}</td>
                    <td>{pct(r.total, pageTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint" style={{ marginTop: 8 }}>
          Dica: muitos cliques em “Ferramenta de espionagem” ou “Revisor” são normais em anúncio novo; muitos em “Fora do país permitido” ou “Aparelho diferente” indicam filtro apertado demais.
        </p>
      </div>

      <div className="card">
        <h2>Últimos cliques</h2>
        {clicks.length === 0 ? (
          <p className="muted">Nenhum clique ainda. Os 50 mais recentes aparecem aqui.</p>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>Quando</th><th>Destino</th><th>Motivo</th><th>País</th><th>Aparelho</th><th>Rede</th><th>Origem</th></tr>
              </thead>
              <tbody>
                {clicks.map((c) => (
                  <tr key={c.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(c.ts)}</td>
                    <td>
                      <Badge kind={c.delivered === 'offer' ? 'active' : 'REDUZIDA'}>{c.delivered === 'offer' ? 'Oferta' : 'Segura'}</Badge>
                      {c.test && <> <Badge kind="draft">teste</Badge></>}
                    </td>
                    <td>
                      {cloakCodeLabel(c.code)}
                      {c.shadow && c.verdict === 'safe' && <span className="muted"> · modo sombra</span>}
                    </td>
                    <td>{c.country ?? '—'}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{deviceLabel(c.ua)}</td>
                    <td>{c.as_org ? `${c.as_org}${c.asn ? ` · AS${c.asn}` : ''}` : c.asn ? `AS${c.asn}` : '—'}</td>
                    <td className="mono">{refererHost(c.referer)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint" style={{ marginTop: 8 }}>Mostrando os {clicks.length} clique(s) mais recente(s). Cliques marcados como <b>teste</b> não entram nos números acima.</p>
      </div>
    </>
  );
}
