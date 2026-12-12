import { buildSnippet } from '@desvio/snippet/src/build';
import { getSettings, listDomains } from '@desvio/db';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { PageHead, Badge } from '@/components/ui';
import { sql } from '@/lib/db';
import { env } from '@/lib/env';
import { messageOf } from '@/lib/form';
import { requireUser } from '@/lib/session';
import { addDomainAction, removeDomainAction, saveRecoveryAction, saveSnippetAction, saveVariantAction, toggleDomainAction } from './actions';

export const metadata = { title: 'Domínios e snippet' };
export const dynamic = 'force-dynamic';

export default async function DomainsPage() {
  const user = await requireUser();
  const admin = user.role === 'admin';
  const q = sql();
  const [domains, settings] = await Promise.all([listDomains(q), getSettings(q)]);
  const recoveryUrl = typeof settings['recoveryUrl'] === 'string' ? settings['recoveryUrl'] : '';
  const variant = (settings['variant'] ?? null) as { param?: string; value?: string } | null;
  const pct = typeof settings['snippetPct'] === 'number' ? settings['snippetPct'] : 0;
  const cur = typeof settings['snippetCurrentVersion'] === 'number' ? settings['snippetCurrentVersion'] : 3;
  const min = typeof settings['snippetMinVersion'] === 'number' ? settings['snippetMinVersion'] : 1;

  let snippet: { tag: string; bytes: number } | null = null;
  let snippetError: string | null = null;
  const edge = env.edgeUrl();
  if (!edge) snippetError = 'Defina EDGE_URL (origem pública do edge, https://…) para gerar o snippet.';
  else if (!recoveryUrl) snippetError = 'Defina o destino de recuperação abaixo.';
  else if (!domains.some((d) => d.enabled)) snippetError = 'Cadastre ao menos um domínio próprio ativo.';
  else {
    try {
      const go = new URL(recoveryUrl);
      go.search = '';
      go.hash = '';
      const b = buildSnippet({ edge: edge.replace(/\/$/, ''), go: go.toString(), pct, v: cur, ownHosts: domains.filter((d) => d.enabled).map((d) => d.host) });
      snippet = { tag: b.tag, bytes: b.bytes };
    } catch (e) {
      snippetError = messageOf(e);
    }
  }

  return (
    <>
      <PageHead title="Domínios e snippet" sub="Seus domínios, o destino de recuperação e o código que vai dentro da página." />

      <div className="card">
        <h2>Domínios próprios</h2>
        <p className="muted">Subdomínios valem automaticamente. <code>www.</code>, porta e maiúsculas são ignorados.</p>
        {domains.length > 0 && (
          <div className="tablewrap">
            <table>
              <thead><tr><th>Domínio</th><th>Descrição</th><th>Estado</th>{admin && <th />}</tr></thead>
              <tbody>
                {domains.map((d) => (
                  <tr key={d.id}>
                    <td className="mono">{d.host}</td>
                    <td className="muted">{d.label ?? '—'}</td>
                    <td><Badge kind={d.enabled ? 'active' : 'draft'}>{d.enabled ? 'ativo' : 'desativado'}</Badge></td>
                    {admin && (
                      <td>
                        <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                          <ActionForm action={toggleDomainAction}>
                            <input type="hidden" name="host" value={d.host} />
                            <input type="hidden" name="enabled" value={String(!d.enabled)} />
                            <SubmitButton variant="plain" small>{d.enabled ? 'Desativar' : 'Ativar'}</SubmitButton>
                          </ActionForm>
                          <ActionForm action={removeDomainAction}>
                            <input type="hidden" name="host" value={d.host} />
                            <SubmitButton variant="danger" small confirm={`Remover ${d.host}? Tráfego nele passa a ser tratado como clone.`}>Remover</SubmitButton>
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
              <div className="field"><label htmlFor="host">Domínio</label><input id="host" name="host" type="text" placeholder="meusite.com.br" required /></div>
              <div className="field"><label htmlFor="label">Descrição (opcional)</label><input id="label" name="label" type="text" /></div>
              <SubmitButton>Adicionar</SubmitButton>
            </div>
          </ActionForm>
        )}
      </div>

      <div className="card">
        <h2>Destino de recuperação</h2>
        <p className="muted">Para onde o tráfego recuperado vai (302 no edge, ou redirect do snippet no clone). Só https; os parâmetros de campanha e o <code>rcid</code> são acrescentados.</p>
        <ActionForm action={saveRecoveryAction}>
          <div className="row">
            <div className="field" style={{ flex: 3 }}><input name="recoveryUrl" type="text" defaultValue={recoveryUrl} placeholder="https://rec.meusite.com.br/lp" disabled={!admin} /></div>
            {admin && <SubmitButton>Salvar</SubmitButton>}
          </div>
        </ActionForm>
      </div>

      <div className="card">
        <h2>Variante reduzida (REDUZIDA)</h2>
        <p className="muted">
          Como o edge pede à <b>sua origem</b> a mesma página sem a camada comercial (headline e ângulo preservados): ele acrescenta{' '}
          <code>?{variant?.param || 'dv'}={variant?.value || 'r'}</code> à requisição que faz à origem (nunca um header). A origem precisa responder 200 com HTML;
          senão o visitante recebe a página completa. Só uma <b>regra</b> com ação REDUZIDA usa isto, e nunca no 1º hit, no domínio próprio, em plataforma de anúncio nem em crawler de IA.
          Os dois campos vazios desligam a variante.
        </p>
        <ActionForm action={saveVariantAction}>
          <div className="row">
            <div className="field"><label htmlFor="param">Parâmetro</label><input id="param" name="param" type="text" defaultValue={variant?.param ?? ''} placeholder="dv" disabled={!admin} /></div>
            <div className="field"><label htmlFor="value">Valor</label><input id="value" name="value" type="text" defaultValue={variant?.value ?? ''} placeholder="r" disabled={!admin} /></div>
            {admin && <SubmitButton>Salvar</SubmitButton>}
          </div>
        </ActionForm>
      </div>

      <div className="card">
        <h2>Snippet de domain lock</h2>
        <p className="muted">
          Cole no <code>&lt;head&gt;</code> da sua página. Roda só quando ela é aberta fora dos seus domínios: no primeiro carregamento só avisa o edge; a partir do segundo, redireciona a fração <b>PCT</b> dos visitantes.
          O percentual vai <b>embutido no código</b>: cópias já feitas mantêm o valor da época. Mudar aqui só vale para quem reinstalar o snippet.
        </p>
        <ActionForm action={saveSnippetAction}>
          <div className="row">
            <div className="field"><label htmlFor="snippetPct">PCT (0-100)</label><input id="snippetPct" name="snippetPct" type="number" min={0} max={100} defaultValue={pct} disabled={!admin} /></div>
            <div className="field"><label htmlFor="snippetCurrentVersion">Versão atual do snippet</label><input id="snippetCurrentVersion" name="snippetCurrentVersion" type="number" min={1} defaultValue={cur} disabled={!admin} /></div>
            <div className="field"><label htmlFor="snippetMinVersion">Versão mínima aceita</label><input id="snippetMinVersion" name="snippetMinVersion" type="number" min={0} defaultValue={min} disabled={!admin} /></div>
            {admin && <SubmitButton>Salvar</SubmitButton>}
          </div>
          <p className="hint">Beacons abaixo da mínima são rejeitados (revogação). Entre a mínima e a atual entram como &quot;snippet antigo&quot;, sem junção por rcid.</p>
        </ActionForm>
        {snippetError && <div className="banner info" style={{ marginTop: 14 }}><span>{snippetError}</span></div>}
        {snippet && (
          <div style={{ marginTop: 14 }}>
            <p className="muted">{snippet.bytes} bytes · versão {cur} · PCT {pct}% (valores salvos, não os do formulário acima)</p>
            <textarea readOnly rows={7} value={snippet.tag} aria-label="Snippet" />
          </div>
        )}
      </div>
    </>
  );
}
