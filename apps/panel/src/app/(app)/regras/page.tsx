import { listDomains, listRules, pendingChanges, ruleDiscards } from '@desvio/db';
import { RuleBuilder } from '@/components/RuleBuilder';
import { PageHead } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { createRuleAction } from './actions';
import { RulesTable, type RuleView } from './RulesTable';

export const metadata = { title: 'Regras' };
export const dynamic = 'force-dynamic';

export default async function RulesPage() {
  const user = await requireUser();
  const admin = user.role === 'admin';
  const q = sql();
  const [rules, disc, pending, domains] = await Promise.all([listRules(q), ruleDiscards(q), pendingChanges(q), listDomains(q)]);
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
          Regra ativa vale no edge <b>depois de publicar</b>. Em tráfego de <b>clone</b> só no <b>retorno</b> do fingerprint (o 1º hit é sempre completo); no <b>seu próprio site</b> vale já no 1º hit, e ENCAMINHAR ali vira página completa.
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
          <RuleBuilder action={createRuleAction} domains={domains.map((d) => d.host)} />
        </div>
      )}
    </>
  );
}
