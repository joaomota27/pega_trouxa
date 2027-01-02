import Link from 'next/link';
import { activeSnapshot, campaignStats, getSettings, listCampaigns, listDomains, type CampaignRow, type DomainRow } from '@desvio/db';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { CopyButton } from '@/components/CopyButton';
import { Badge, Help, PageHead, fmtInt } from '@/components/ui';
import { accountIdOf } from '@/lib/account';
import { sql } from '@/lib/db';
import { publicEdgeUrl } from '@/lib/edge-url';
import { env } from '@/lib/env';
import { guardSnippet } from '@/lib/snippet-from-snapshot';
import { requireUser } from '@/lib/session';
import {
  createCampaignAction,
  deleteCampaignAction,
  duplicateCampaignAction,
  republishCampaignAction,
  toggleCampaignAction,
  updateCampaignAction,
} from './actions';

export const metadata = { title: 'Campanhas (cloaker)' };
export const dynamic = 'force-dynamic';

const PLATFORMS = ['meta', 'google', 'tiktok', 'kwai', 'taboola', 'mgid', 'outros'] as const;

type FilterShape = {
  countries?: { mode?: string; list?: string[] };
  languages?: { mode?: string; list?: string[] };
  device?: string;
  blockVpn?: boolean;
  blockEmulated?: boolean;
  blockSpyTools?: boolean;
  blockReferer?: boolean;
  onlyAds?: boolean;
};
type GuardShape = { mode?: string; target?: string; url?: string; pct?: number; firstHit?: boolean; hourlyCap?: number };

function CampaignForm({ c, domains }: { c?: CampaignRow; domains: DomainRow[] }) {
  const f = (c?.filters ?? {}) as FilterShape;
  const g = (c?.clone_guard ?? {}) as GuardShape;
  const idp = c?.id ?? 'novo';
  const own = domains.filter((d) => d.kind === 'own' && d.enabled);
  const none = !c;
  return (
    <>
      <div className="row">
        <div className="field" style={{ flex: 2 }}>
          <label htmlFor={`name-${idp}`}>Nome (só para você)</label>
          <input id={`name-${idp}`} name="name" type="text" defaultValue={c?.name ?? ''} required placeholder="Oferta X — Meta" />
        </div>
        <div className="field">
          <label htmlFor={`slug-${idp}`}>Apelido do link</label>
          <input id={`slug-${idp}`} name="slug" type="text" defaultValue={c?.slug ?? ''} required placeholder="oferta-x" pattern="[a-z0-9][a-z0-9\-]{0,38}[a-z0-9]" />
          <p className="hint">Vira o final do link: <code>/go/apelido</code>. Só minúsculas, números e hífen.</p>
        </div>
        <div className="field">
          <label htmlFor={`platform-${idp}`}>Plataforma do anúncio</label>
          <select id={`platform-${idp}`} name="platform" defaultValue={c?.platform ?? 'meta'}>
            {PLATFORMS.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="row">
        <div className="field" style={{ flex: 2 }}>
          <label htmlFor={`offer-${idp}`}>Página de oferta (para onde vai quem é cliente)</label>
          <input id={`offer-${idp}`} name="offerUrl" type="text" defaultValue={c?.offer_url ?? ''} required placeholder="https://seusite.com.br/oferta" />
        </div>
        <div className="field" style={{ flex: 2 }}>
          <label htmlFor={`safe-${idp}`}>Página segura (para onde vai revisor e robô)</label>
          <input id={`safe-${idp}`} name="safeUrl" type="text" defaultValue={c?.safe_url ?? ''} required placeholder="https://seusite.com.br/artigo" />
        </div>
      </div>
      <div className="row">
        <div className="field">
          <label htmlFor={`domain-${idp}`}>Domínio do link</label>
          <select id={`domain-${idp}`} name="domainId" defaultValue={c?.domain_id ?? ''}>
            <option value="">Sem domínio (só guardo a campanha)</option>
            {own.map((d) => (
              <option key={d.id} value={d.id}>{d.host}</option>
            ))}
          </select>
          <p className="hint">Precisa ser um site seu já cadastrado em <a href="/dominios">Meus sites e código</a> (o painel liga a rota na Cloudflare).</p>
        </div>
        <div className="field" style={{ flex: 2 }}>
          <label htmlFor={`fallback-${idp}`}>Reserva da página segura (opcional)</label>
          <input id={`fallback-${idp}`} name="safeFallback" type="text" defaultValue={c?.safe_fallback ?? ''} placeholder="https://seguro.exemplo.com/artigo" />
        </div>
      </div>

      <details className="adv" style={{ marginTop: 8 }}>
        <summary>Ajustes finos (filtros, teste A/B e guard de clone)</summary>
        <div className="row" style={{ marginTop: 10 }}>
          <div className="field">
            <label htmlFor={`device-${idp}`}>Aparelho</label>
            <select id={`device-${idp}`} name="device" defaultValue={f.device ?? 'any'}>
              <option value="any">qualquer</option>
              <option value="mobile">só celular</option>
              <option value="desktop">só computador</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={`split-${idp}`}>Teste A/B — % que vai para a oferta</label>
            <input id={`split-${idp}`} name="splitPct" type="number" min={0} max={100} defaultValue={c?.split_pct ?? 0} />
            <p className="hint">0 = todos vão para a oferta (padrão).</p>
          </div>
          <div className="field">
            <label htmlFor={`shadow-${idp}`}>Modo sombra</label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', paddingTop: 8 }}>
              <input id={`shadow-${idp}`} name="shadow" type="checkbox" defaultChecked={c?.shadow ?? false} /> só registra, nunca esconde a oferta
            </label>
          </div>
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor={`cmode-${idp}`}>Países (códigos de 2 letras)</label>
            <div className="row" style={{ gap: 6 }}>
              <select name="countriesMode" defaultValue={f.countries?.mode ?? 'allow'} aria-label="Modo da lista de países" style={{ width: 110 }}>
                <option value="allow">só estes</option>
                <option value="block">exceto estes</option>
              </select>
              <input id={`cmode-${idp}`} name="countries" type="text" defaultValue={(f.countries?.list ?? []).join(', ')} placeholder="BR, PT" style={{ flex: 1 }} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={`lmode-${idp}`}>Idiomas (ex.: pt, en)</label>
            <div className="row" style={{ gap: 6 }}>
              <select name="languagesMode" defaultValue={f.languages?.mode ?? 'allow'} aria-label="Modo da lista de idiomas" style={{ width: 110 }}>
                <option value="allow">só estes</option>
                <option value="block">exceto estes</option>
              </select>
              <input id={`lmode-${idp}`} name="languages" type="text" defaultValue={(f.languages?.list ?? []).join(', ')} placeholder="pt" style={{ flex: 1 }} />
            </div>
          </div>
        </div>
        <div className="row" style={{ flexWrap: 'wrap', gap: 14 }}>
          {(
            [
              ['blockVpn', 'Esconder de VPN e nuvem', f.blockVpn],
              ['blockEmulated', 'Esconder de celular emulado', f.blockEmulated],
              ['blockSpyTools', 'Esconder de espiões (spy tools)', f.blockSpyTools],
              ['blockReferer', 'Esconder de quem vem da biblioteca de anúncios', f.blockReferer],
            ] as const
          ).map(([name, label, value]) => (
            <label key={name} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input type="checkbox" name={name} defaultChecked={none ? true : value !== false} /> {label}
            </label>
          ))}
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" name="onlyAds" defaultChecked={none ? true : f.onlyAds === true} /> Só abrir a oferta com marca de anúncio (utm, fbclid, gclid); link direto ou copiado vai para a página segura
          </label>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <div className="field">
            <label htmlFor={`cgmode-${idp}`}>Guard de clone (cópia do seu site)</label>
            <select id={`cgmode-${idp}`} name="cloneMode" defaultValue={g.mode ?? 'off'}>
              <option value="off">desligado</option>
              <option value="beacon">só avisar o sistema</option>
              <option value="redirect">avisar e mandar de volta</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={`cgtarget-${idp}`}>Para onde mandar o clone</label>
            <select id={`cgtarget-${idp}`} name="cloneTarget" defaultValue={g.target ?? 'backend'}>
              <option value="backend">página segura da campanha</option>
              <option value="safe">página segura (sem parâmetros)</option>
              <option value="url">endereço fixo abaixo</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={`cgurl-${idp}`}>Endereço fixo (se escolheu “endereço fixo”)</label>
            <input id={`cgurl-${idp}`} name="cloneUrl" type="text" defaultValue={g.url ?? ''} placeholder="https://destino.exemplo.com" />
          </div>
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor={`cgpct-${idp}`}>% dos visitantes do clone que voltam</label>
            <input id={`cgpct-${idp}`} name="clonePct" type="number" min={0} max={100} defaultValue={g.pct ?? 40} />
          </div>
          <div className="field">
            <label htmlFor={`cgcap-${idp}`}>Máximo de avisos por hora (por clone)</label>
            <input id={`cgcap-${idp}`} name="cloneCap" type="number" min={0} defaultValue={g.hourlyCap ?? 200} />
          </div>
          <div className="field">
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', paddingTop: 24 }}>
              <input type="checkbox" name="cloneFirstHit" defaultChecked={g.firstHit ?? false} /> mandar já na primeira visita
            </label>
          </div>
        </div>
      </details>

      <div className="row" style={{ marginTop: 12, alignItems: 'center' }}>
        {c && <input type="hidden" name="id" value={c.id} />}
        <SubmitButton>{c ? 'Salvar mudanças' : 'Criar campanha'}</SubmitButton>
      </div>
    </>
  );
}

export default async function CloakersPage() {
  const user = await requireUser();
  const admin = user.role === 'admin';
  const q = sql();
  const accountId = await accountIdOf(q, user.id);
  const [campaigns, stats, domains, snapshot, settings] = await Promise.all([
    listCampaigns(q, accountId),
    campaignStats(q, accountId),
    listDomains(q),
    activeSnapshot(q),
    getSettings(q),
  ]);
  const statsBy = new Map(stats.map((s) => [s.campaign_id, s]));
  const domainsById = new Map(domains.map((d) => [d.id, d]));
  const ownHosts = snapshot
    ? [...snapshot.ownHosts, ...(snapshot.safeHosts ?? [])]
    : domains.filter((d) => d.kind === 'own').map((d) => d.host);
  const edge = publicEdgeUrl(settings) ?? undefined;
  const workerBase = edge ? new URL(edge).origin : null;
  const version = snapshot?.snippetCurrentVersion ?? 1;
  const kvReady = env.kv() !== null;

  return (
    <>
      <PageHead eyebrow="Controle do tráfego" title="Campanhas (cloaker)" sub="Crie um link de anúncio que mostra a oferta para quem é cliente e a página segura para revisor, robô e espião." />
      <Help title="Como funciona (leia uma vez)">
        <p><b>1)</b> Cadastre um site seu em <a href="/dominios">Meus sites e código</a> (isso liga o domínio ao sistema na Cloudflare). <b>2)</b> Crie a campanha aqui com a página de oferta e a página segura; use o link <code>/go/apelido</code> no anúncio. <b>3)</b> Clique em <b>Ativar</b>. Pronto: o link já decide quem vê a oferta e quem vê a página segura, e cada clique aparece no contador abaixo.</p>
        <p>O <b>guard de clone</b> é outro código, opcional: cole-o na sua página de oferta para avisar o sistema quando alguém copiar o seu site.</p>
      </Help>
      {!kvReady && (
        <div className="banner err" role="alert">
          <span>O painel não está ligado ao KV da Cloudflare: as campanhas ficam salvas aqui, mas não chegam ao edge. Peça para preencher CF_ACCOUNT_ID, CF_KV_NAMESPACE_ID e CF_API_TOKEN no painel.</span>
        </div>
      )}

      <div className="card">
        <h2>Suas campanhas</h2>
        {campaigns.length === 0 ? (
          <p className="muted">Nenhuma ainda. {admin ? 'Crie a primeira abaixo.' : 'Peça a um administrador para criar.'}</p>
        ) : (
          campaigns.map((c) => {
            const d = c.domain_id ? domainsById.get(c.domain_id) : undefined;
            const st = statsBy.get(c.id);
            const ownLink = d ? `https://${d.host}/go/${c.slug}` : null;
            const link = ownLink ?? (workerBase ? `${workerBase}/go/${c.slug}` : null);
            const guard = guardSnippet(edge, c.slug, version, ownHosts);
            return (
              <div key={c.id} className="card" style={{ background: 'var(--surface-2)', marginBottom: 14 }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <h2 style={{ marginBottom: 4 }}>
                      {c.name} <span className="mono muted">/go/{c.slug}</span>{' '}
                      <Badge kind={c.status === 'active' ? 'active' : c.status === 'paused' ? 'redirected' : 'draft'}>
                        {c.status === 'active' ? 'ativa' : c.status === 'paused' ? 'pausada' : c.status === 'archived' ? 'arquivada' : 'rascunho'}
                      </Badge>
                    </h2>
                    <p className="muted" style={{ margin: 0 }}>
                      {c.platform} · {fmtInt(st?.total ?? 0)} cliques ({fmtInt(st?.last24 ?? 0)} nas últimas 24h) · oferta {fmtInt(st?.offer ?? 0)} · página segura {fmtInt(st?.safe ?? 0)}
                    </p>
                    {link ? (
                      <>
                        <p style={{ margin: '6px 0 0' }}>
                          {ownLink ? 'Link do anúncio: ' : 'Link do anúncio (endereço do Worker): '}
                          <a href={link} target="_blank" rel="noopener noreferrer" className="mono">{link}</a>
                          {c.status !== 'active' && <span className="muted"> (ative para o link valer)</span>}
                        </p>
                        {!ownLink && (
                          <p className="muted" style={{ margin: '4px 0 0' }}>
                            Use este link no anúncio. Ele funciona sem domínio escolhido. Para usar um endereço seu, edite a campanha e escolha o site.
                          </p>
                        )}
                        <div className="row" style={{ marginTop: 8, gap: 8, flexWrap: 'wrap' }}>
                          <CopyButton value={link} label="Copiar link" />
                          <a className="btn small" href={`${link}?__v=1&utm_source=teste`} target="_blank" rel="noopener noreferrer" title="Abre como teste: não entra nos números">
                            Testar link
                          </a>
                        </div>
                      </>
                    ) : (
                      <p className="muted" style={{ margin: '6px 0 0' }}>Sem domínio e sem endereço do Worker configurado: edite a campanha e escolha um site seu para gerar o link.</p>
                    )}
                    <p style={{ margin: '8px 0 0' }}>
                      <Link href={`/cloakers/${c.id}`}>Ver cliques, gráfico e motivos →</Link>
                    </p>
                  </div>
                </div>
                {admin && (
                  <div className="row" style={{ marginTop: 12, flexWrap: 'wrap', gap: 8 }}>
                    <ActionForm action={toggleCampaignAction} resetOnSuccess={false}>
                      <input type="hidden" name="id" value={c.id} />
                      <input type="hidden" name="next" value={c.status === 'active' ? 'paused' : 'active'} />
                      <SubmitButton variant="plain" small>{c.status === 'active' ? 'Pausar' : 'Ativar'}</SubmitButton>
                    </ActionForm>
                    <ActionForm action={republishCampaignAction} resetOnSuccess={false}>
                      <input type="hidden" name="id" value={c.id} />
                      <SubmitButton variant="plain" small>Publicar no edge</SubmitButton>
                    </ActionForm>
                    <ActionForm action={duplicateCampaignAction} resetOnSuccess={false}>
                      <input type="hidden" name="id" value={c.id} />
                      <SubmitButton variant="plain" small>Duplicar</SubmitButton>
                    </ActionForm>
                    <ActionForm action={deleteCampaignAction}>
                      <input type="hidden" name="id" value={c.id} />
                      <input type="hidden" name="slug" value={c.slug} />
                      <SubmitButton variant="danger" small confirm={`Excluir a campanha ${c.name}? O link /go/${c.slug} deixa de funcionar.`}>Excluir</SubmitButton>
                    </ActionForm>
                  </div>
                )}
                {admin && (
                  <details className="adv" style={{ marginTop: 12 }}>
                    <summary>Editar campanha</summary>
                    <ActionForm action={updateCampaignAction} resetOnSuccess={false}>
                      <CampaignForm c={c} domains={domains} />
                    </ActionForm>
                  </details>
                )}
                <details className="adv" style={{ marginTop: 8 }}>
                  <summary>Código do guard de clone (para colar na página de oferta)</summary>
                  <p className="hint" style={{ marginTop: 8 }}>
                    Cole este código dentro do <code>&lt;head&gt;</code> da sua página de oferta. Numa cópia (endereço que não é seu), ele avisa o sistema e, conforme o guard configurado, manda o visitante de volta. No seu próprio domínio, ele age como <b>escudo anti-IA</b>: navegador automatizado, headless ou agente de IA (ChatGPT, Claude, Perplexity, Cursor etc.) recebe um aviso no lugar da página.
                  </p>
                  {guard.ok ? (
                    <>
                      <p className="muted">{guard.bytes} bytes · campanha <span className="mono">{c.slug}</span></p>
                      <textarea readOnly rows={5} value={guard.tag} aria-label={`Código do guard de clone da campanha ${c.slug}`} />
                    </>
                  ) : (
                    <div className="banner info"><span>{guard.error}</span></div>
                  )}
                </details>
              </div>
            );
          })
        )}
      </div>

      {admin && (
        <div className="card">
          <h2>Nova campanha</h2>
          <p className="muted">A campanha nasce como rascunho: o link já existe, mas só depois de <b>Ativar</b> ele mostra a oferta (antes disso manda para a página segura).</p>
          {domains.filter((d) => d.kind === 'own' && d.enabled).length === 0 && (
            <div className="banner info"><span>Você ainda não tem site cadastrado. <a href="/dominios">Cadastre um em Meus sites e código</a> para o link /go funcionar no seu domínio.</span></div>
          )}
          <ActionForm action={createCampaignAction}>
            <CampaignForm domains={domains} />
          </ActionForm>
        </div>
      )}
    </>
  );
}
