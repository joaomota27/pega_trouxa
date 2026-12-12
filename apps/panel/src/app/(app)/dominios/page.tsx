import { activeSnapshot, getSettings, listDomains } from '@desvio/db';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { PageHead, Badge, Help } from '@/components/ui';
import { sql } from '@/lib/db';
import { env } from '@/lib/env';
import { snippetFromSnapshot } from '@/lib/snippet-from-snapshot';
import { requireUser } from '@/lib/session';
import { addDomainAction, removeDomainAction, saveSafeUrlAction, saveRecoveryAction, saveSnippetAction, saveVariantAction, toggleDomainAction } from './actions';

export const metadata = { title: 'Meus sites e código' };
export const dynamic = 'force-dynamic';

export default async function DomainsPage() {
  const user = await requireUser();
  const admin = user.role === 'admin';
  const q = sql();
  const [domains, settings, snapshot] = await Promise.all([listDomains(q), getSettings(q), activeSnapshot(q)]);
  const recoveryUrl = typeof settings['recoveryUrl'] === 'string' ? settings['recoveryUrl'] : '';
  const variant = (settings['variant'] ?? null) as { param?: string; value?: string } | null;
  const pct = typeof (settings['allocation'] as { globalPct?: unknown } | undefined)?.globalPct === 'number' ? (settings['allocation'] as { globalPct: number }).globalPct : 0;
  const cur = typeof settings['snippetCurrentVersion'] === 'number' ? settings['snippetCurrentVersion'] : 3;
  const min = typeof settings['snippetMinVersion'] === 'number' ? settings['snippetMinVersion'] : 1;

  // O código vem do snapshot PUBLICADO. `pausedDraft` é o rascunho: pausar aqui ainda não mudou o código gerado.
  const view = snippetFromSnapshot(snapshot, env.edgeUrl() ?? undefined);
  const pausedDraft = (settings['allocation'] as { paused?: boolean } | undefined)?.paused === true;

  return (
    <>
      <PageHead title="Meus sites e código" sub="Cadastre seus sites, diga para onde levar quem está numa cópia e pegue o código para colar." />
      <Help title="Como funciona (leia uma vez)">
        <p>Para trazer visitantes de volta, faça 3 coisas, nesta ordem: <b>1)</b> cadastre o endereço do seu site, <b>2)</b> diga qual página recebe quem está numa cópia e <b>3)</b> cole um pequeno código na sua página. Depois clique em <b>Publicar</b>.</p>
        <p>O código só age quando a sua página é aberta em um endereço que não é o seu. No seu site de verdade ele não faz nada.</p>
      </Help>

      <div className="card">
        <h2>1. Seus sites</h2>
        <p className="muted">Cole o <b>link do seu site</b>, do jeito que está no navegador (pode ser com <code>https://</code> e com página no final, ex.: <code>https://meusite.com.br/oferta</code>). O painel pega o endereço sozinho e já vale para o site inteiro e para todos os subdomínios (<code>www.</code>, <code>loja.</code>…). Ao cadastrar, ele também liga o site ao sistema na Cloudflare. Os botões <b>Ver como espião</b> e <b>Ver completa</b> abrem o seu site para você conferir o que cada visitante veria (só funcionam em sites que passam pelo edge e depois de publicar).</p>
        {domains.length > 0 && (
          <div className="tablewrap">
            <table>
              <thead><tr><th>Site</th><th>Tipo</th><th>Anotação</th><th>Situação</th>{admin && <th />}</tr></thead>
              <tbody>
                {domains.map((d) => (
                  <tr key={d.id}>
                    <td><span className="mono">{d.host}</span> <span className="muted">e todos os subdomínios</span></td>
                    <td><Badge kind={d.kind === 'safe' ? 'reduced' : 'allow'}>{d.kind === 'safe' ? 'página segura' : 'meu site'}</Badge></td>
                    <td className="muted">{d.label ?? '—'}</td>
                    <td><Badge kind={d.enabled ? 'active' : 'draft'}>{d.enabled ? 'ativo' : 'desligado'}</Badge></td>
                    {admin && (
                      <td>
                        <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                          {d.enabled && d.kind === 'own' && (
                            <>
                              <a className="btn small" href={`https://${d.host}/?__v=2`} target="_blank" rel="noopener noreferrer" title="Abre o site como um espião veria: a versão reduzida">Ver como espião</a>
                              <a className="btn small" href={`https://${d.host}/?__v=1`} target="_blank" rel="noopener noreferrer" title="Abre a página completa, ignorando as regras">Ver completa</a>
                            </>
                          )}
                          <ActionForm action={toggleDomainAction}>
                            <input type="hidden" name="host" value={d.host} />
                            <input type="hidden" name="enabled" value={String(!d.enabled)} />
                            <SubmitButton variant="plain" small>{d.enabled ? 'Desligar' : 'Ligar'}</SubmitButton>
                          </ActionForm>
                          <ActionForm action={removeDomainAction}>
                            <input type="hidden" name="host" value={d.host} />
                            <SubmitButton variant="danger" small confirm={`Remover ${d.host}? Quem acessar esse endereço passa a ser tratado como cópia.`}>Remover</SubmitButton>
                          </ActionForm>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {admin && (
          <ActionForm action={addDomainAction}>
            <div className="row" style={{ marginTop: 14 }}>
              <div className="field"><label htmlFor="host">Link do seu site</label><input id="host" name="host" type="text" placeholder="https://meusite.com.br" required /></div>
              <div className="field"><label htmlFor="kind">Tipo</label>
                <select id="kind" name="kind" defaultValue="own"><option value="own">Meu site</option><option value="safe">Domínio da página segura</option></select></div>
              <div className="field"><label htmlFor="label">Anotação (opcional)</label><input id="label" name="label" type="text" /></div>
              <SubmitButton>Adicionar</SubmitButton>
            </div>
          </ActionForm>
        )}
      </div>

      <div className="card">
        <h2>2. Para onde levar quem está numa cópia</h2>
        <p className="muted">Cole o endereço completo da página que recebe os visitantes de volta (precisa começar com <code>https://</code>). Os dados da campanha (utm, fbclid…) vão junto, para você continuar medindo.</p>
        <ActionForm action={saveRecoveryAction}>
          <div className="row">
            <div className="field" style={{ flex: 3 }}><input name="recoveryUrl" type="text" defaultValue={recoveryUrl} placeholder="https://rec.meusite.com.br/lp" disabled={!admin} /></div>
            {admin && <SubmitButton>Salvar</SubmitButton>}
          </div>
        </ActionForm>
      </div>

      {domains.some((d) => d.kind === 'own') && (
        <div className="card">
          <h2>Opcional: página segura (por site)</h2>
          <p className="muted">
            Quando uma regra pedir a versão reduzida de um site, o visitante recebe <b>esta página</b> no lugar da completa. Cole o endereço de uma página sua
            que não mostre o preço, <b>hospedada num domínio do tipo “página segura”</b> (cadastre-o acima, no passo 1, escolhendo esse tipo; um domínio de página segura nunca é um site seu). Ela vale por site e tem prioridade sobre a versão por parâmetro (abaixo). O painel confere se a página abre e se é
            <b> diferente</b> da completa: se for idêntica, não salva.
          </p>
          <p className="hint"><b>Atenção:</b> quem abrir o endereço de um domínio de página segura vê só a página dele, sem nenhuma regra. Funciona bem em <b>página estática</b>. Imagens, CSS e links com endereço relativo (<code>/img/a.png</code>) são pedidos ao <b>seu site</b>, não ao endereço da página sem preço; se ela depende de arquivos próprios, use endereços completos (https://…) dentro dela.</p>
          {domains.filter((d) => d.kind === 'own').map((d) => (
            <ActionForm key={d.id} action={saveSafeUrlAction}>
              <input type="hidden" name="host" value={d.host} />
              <div className="row" style={{ marginTop: 10 }}>
                <div className="field" style={{ flex: 3 }}>
                  <label htmlFor={`decoy-${d.id}`}>{d.host}</label>
                  <input id={`decoy-${d.id}`} name="safeUrl" type="text" defaultValue={d.safe_url ?? ''} placeholder="https://semprecos.exemplo.com/oferta" disabled={!admin} />
                </div>
                {admin && <SubmitButton>Salvar</SubmitButton>}
              </div>
            </ActionForm>
          ))}
        </div>
      )}

      <div className="card">
        <h2>Opcional: versão reduzida da página</h2>
        <p className="muted">
          Use só se o seu site souber mostrar uma versão mais simples da mesma página (sem a parte comercial). Quando uma <b>regra</b> pedir a versão reduzida, o sistema abre o seu site com{' '}
          <code>?{variant?.param || 'dv'}={variant?.value || 'r'}</code> no final do endereço, e o seu site decide o que mostrar. Se o seu site não responder com uma página normal, o visitante vê a página completa.
          Nunca vale na primeira visita, no seu próprio site, para robôs de anúncio nem para robôs de IA. Deixe os dois campos vazios para desligar.
        </p>
        <ActionForm action={saveVariantAction}>
          <div className="row">
            <div className="field"><label htmlFor="param">Nome (parte antes do =)</label><input id="param" name="param" type="text" defaultValue={variant?.param ?? ''} placeholder="dv" disabled={!admin} /></div>
            <div className="field"><label htmlFor="value">Valor (parte depois do =)</label><input id="value" name="value" type="text" defaultValue={variant?.value ?? ''} placeholder="r" disabled={!admin} /></div>
            {admin && <SubmitButton>Salvar</SubmitButton>}
          </div>
        </ActionForm>
      </div>

      <div className="card">
        <h2>3. Código para colar na sua página</h2>
        <p className="muted">
          Copie o código abaixo e cole dentro do <code>&lt;head&gt;</code> da sua página. Ele não muda nada para o seu público: só age em cópias. Na primeira visita a uma cópia ele apenas avisa o sistema; da segunda em diante, manda parte dos visitantes de volta.
        </p>
        <ActionForm action={saveSnippetAction}>
          <div className="row">
            <div className="field">
              <label>% desviado pelo código</label>
              <div style={{ padding: '8px 0' }}><b>{pct}%</b> · <a href="/alocacao">mudar em Quanto desviar</a></div>
            </div>
            <div className="field"><label htmlFor="snippetCurrentVersion">Versão atual do código</label><input id="snippetCurrentVersion" name="snippetCurrentVersion" type="number" min={1} defaultValue={cur} disabled={!admin} /></div>
            <div className="field"><label htmlFor="snippetMinVersion">Versão mais antiga aceita</label><input id="snippetMinVersion" name="snippetMinVersion" type="number" min={0} defaultValue={min} disabled={!admin} /></div>
            {admin && <SubmitButton>Salvar</SubmitButton>}
          </div>
          <p className="hint"><b>A porcentagem é a mesma de “Quanto desviar”</b> (um controle só). <b>Atenção:</b> ela fica gravada dentro do código. Cópias que já pegaram o código mantêm o valor antigo; só recebem o novo valor quando você <b>reinstalar o código</b>. Só mexa nas versões se souber o que está fazendo: avisos de versões abaixo da mais antiga aceita são ignorados.</p>
        </ActionForm>
        {(view.ok ? view.pct === 0 : pct === 0) && (
          <div className="banner err" role="alert" data-testid="zero-pct" style={{ marginTop: 14 }}>
            <span><b>Com 0%, ninguém volta.</b> O desvio automático está desligado: nenhum visitante de cópia é mandado de volta. (Só regras de encaminhar ou redirecionar continuam valendo.) Suba a porcentagem em <a href="/alocacao">Quanto desviar</a> e publique.</span>
          </div>
        )}
        {(pausedDraft || (view.ok && view.paused)) && (
          <div className="banner" role="note" data-testid="paused-note" style={{ marginTop: 14 }}>
            <span><b>Desvio pausado.</b> O código gerado já nasce sem redirecionar, mas <b>o código já instalado em cópias ainda desvia até você reinstalar</b>. Pausar não alcança as cópias que já têm o código antigo.</span>
          </div>
        )}
        {!view.ok && <div className="banner info" style={{ marginTop: 14 }}><span>{view.error}</span></div>}
        {view.ok && (
          <div style={{ marginTop: 14 }}>
            <p className="muted">{view.bytes} bytes · versão {view.version} · {view.pct}%{view.paused ? ' (pausado)' : ''} · gerado da versão publicada <span className="mono">{view.configVersion}</span>. Mudanças ainda não publicadas não entram aqui.</p>
            <textarea readOnly rows={7} value={view.tag} aria-label="Código para colar na página" />
          </div>
        )}
      </div>
    </>
  );
}
