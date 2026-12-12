import { listRules, pendingChanges, ruleDiscards } from '@desvio/db';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { PageHead } from '@/components/ui';
import { sql } from '@/lib/db';
import { RULE_FIELDS, RULE_OPS } from '@/lib/rule-form';
import { requireUser } from '@/lib/session';
import { createRuleAction } from './actions';
import { RulesTable, type RuleView } from './RulesTable';

export const metadata = { title: 'Regras' };
export const dynamic = 'force-dynamic';

export default async function RulesPage() {
  const user = await requireUser();
  const admin = user.role === 'admin';
  const q = sql();
  const [rules, disc, pending] = await Promise.all([listRules(q), ruleDiscards(q), pendingChanges(q)]);
  const view: RuleView[] = rules.map((r) => ({
    id: r.id,
    name: r.name,
    condition: JSON.stringify(r.condition),
    action: r.action,
    status: r.status,
    dryRunMatched: r.dry_run_matched,
    dryRunAt: r.dry_run_at ? new Date(r.dry_run_at).toISOString() : null,
  }));
  return (
    <>
      <PageHead title="Regras" sub="Ordem importa: a primeira que casar decide. Nenhuma regra ativa sem dry-run." />
      {pending.error && (
        <div className="banner err"><span>Publicação bloqueada: {pending.error}</span></div>
      )}
      <div className={disc.discarded.length > 0 ? 'banner err' : 'banner info'} data-testid="rule-discards">
        <span>
          {disc.version === null
            ? 'Nenhuma configuração publicada ainda.'
            : <>Config ativa <code>{disc.version}</code>: <b>{disc.loaded}</b> de {disc.total} regra(s) carregada(s) pelo parser do edge,{' '}
                <b>{disc.discarded.length}</b> descartada(s){disc.discarded.length > 0 ? `: ${disc.discarded.join(' · ')}` : ''}. (Calculado sobre o snapshot publicado; não confirma o que um edge real carregou.)</>}
        </span>
      </div>
      <div className="banner info">
        <span>
          Regra ativa vale no edge <b>depois de publicar</b>, só em tráfego de clone e só no <b>retorno</b> do fingerprint (o 1º hit é sempre completo).
          Bloqueio de IA e allowlist vêm antes e nunca são alteradas. Regra que casa isenta do rate limit. Pausar a alocação vale também contra ENCAMINHAR. REDUZIDA pede a variante à origem (configure em Domínios) e só existe por regra; sem variante configurada vira página completa.
          Campos: só dados da requisição (país, ASN, host, caminho, score, origem do tráfego: meta, google, tiktok, outros).
        </span>
      </div>
      <div className="card">
        <RulesTable initial={view} editable={admin} />
      </div>
      {admin && (
        <div className="card">
          <h2>Nova regra</h2>
          <ActionForm action={createRuleAction}>
            <div className="row">
              <div className="field" style={{ flex: 2 }}>
                <label htmlFor="name">Nome</label>
                <input id="name" name="name" type="text" required />
              </div>
              <div className="field">
                <label htmlFor="field">Campo</label>
                <select id="field" name="field" defaultValue="country">{RULE_FIELDS.map((f) => <option key={f}>{f}</option>)}</select>
              </div>
              <div className="field">
                <label htmlFor="op">Operador</label>
                <select id="op" name="op" defaultValue="eq">{RULE_OPS.map((o) => <option key={o}>{o}</option>)}</select>
              </div>
              <div className="field" style={{ flex: 2 }}>
                <label htmlFor="value">Valor</label>
                <input id="value" name="value" type="text" placeholder="BR   ·   em: BR, US   ·   número para score/asn   ·   vazio em existe/ausente" />
              </div>
              <div className="field">
                <label htmlFor="action">Ação</label>
                <select id="action" name="action" defaultValue="ENCAMINHAR"><option>COMPLETA</option><option>ENCAMINHAR</option><option>REDUZIDA</option></select>
              </div>
            </div>
            <details style={{ margin: '12px 0' }}>
              <summary>Condição composta (JSON avançado)</summary>
              <div className="field" style={{ marginTop: 8 }}>
                <textarea name="advanced" placeholder='{"all":[{"field":"country","op":"eq","value":"BR"},{"field":"score","op":"gte","value":70}]}' />
                <p className="hint">Se preenchido, substitui campo/operador/valor. Aceita all e any, até 3 níveis e 20 condições.</p>
              </div>
            </details>
            <SubmitButton>Criar rascunho</SubmitButton>
          </ActionForm>
        </div>
      )}
    </>
  );
}
