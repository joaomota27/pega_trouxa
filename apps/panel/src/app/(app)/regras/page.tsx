import { listDomains, listRules, pendingChanges, ruleDiscards } from '@desvio/db';
import { RuleBuilder } from '@/components/RuleBuilder';
import { Help, PageHead } from '@/components/ui';
import { actionText, describeCondition } from '@/lib/words';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { createRuleAction } from './actions';
import { RulesTable, type RuleView } from './RulesTable';

export const metadata = { title: 'Regras especiais' };

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['pt-BR'], { type: 'region' });
  } catch {
    return null;
  }
})();
const countryName = (code: string): string | undefined => {
  try {
    return regionNames?.of(code) ?? undefined;
  } catch {
    return undefined;
  }
};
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
    text: `Quando ${describeCondition(r.condition, countryName, r.scope)}`,
    actionText: r.action === 'REDIRECIONAR' && r.target ? `redirecionar para ${r.target}` : actionText(r.action),
    action: r.action,
    status: r.status,
    dryRunMatched: r.dry_run_matched,
    dryRunAt: r.dry_run_at ? new Date(r.dry_run_at).toISOString() : null,
  }));
  return (
    <>
      <PageHead eyebrow="Controle do tráfego" title="Regras especiais" sub="Casos em que você quer um tratamento diferente do padrão. Opcional: sem regras, vale só o que está em “Quanto desviar”." />
      <Help title="Como funcionam as regras (leia uma vez)">
        <p>Uma regra é uma frase do tipo: <b>“Quando o visitante for do Brasil E vier do Meta, então desvie”</b>. Você monta escolhendo nas listas, sem digitar código.</p>
        <p>Siga estes passos: <b>1)</b> crie a regra abaixo, <b>2)</b> clique em <b>Testar</b> para ver em quantas visitas reais das últimas 24 h ela teria valido, <b>3)</b> clique em <b>Ligar</b> e <b>4)</b> vá em <b>Publicar</b>. Só vale no ar depois disso.</p>
        <p>Se mais de uma regra servir para a mesma visita, <b>a de cima ganha</b>. Mude a ordem com as setas.</p>
        <p><b>“Vale em”:</b> por padrão a regra vale no site inteiro. Preencha com um caminho (ex.: <code>/oferta</code>) para ela valer só nessa página e nas de dentro dela. Assim a regra não pega o <code>/obrigado</code> nem o checkout.</p>
        <p><b>Redirecionar para outro endereço:</b> escolha essa ação e informe o endereço de destino. Exemplo: “Quando vier do Meta → redirecionar para <code>https://a.com</code>”, e uma segunda regra para o resto. Vale desde a primeira visita, inclusive no seu próprio site, mas só em sites que passam pelo edge (domínio seu na Cloudflare). Os dados da campanha vão junto no link.</p>
        <p><b>Quem veio de biblioteca de anúncios:</b> escolha “Veio de biblioteca de anúncios” e a condição “for conhecido” para pegar Facebook, Google ou TikTok. É um palpite, não uma prova: Google e TikTok têm endereço próprio e são identificados com segurança. No Facebook o navegador não conta de qual página veio, então o sistema só reconhece quando o link traz as variáveis do anúncio sem preencher (algo como <code>{'{{campaign.name}}'}</code>) ou quando o navegador entrega o endereço da biblioteca. Se você não usa essas variáveis nos seus links, boa parte dessas visitas não será pega.</p>
        <p>Regras <b>nunca</b> mudam o que robôs de anúncios e robôs de IA veem. Em cópias do seu site, uma regra só vale a partir da segunda visita da pessoa; no seu próprio site vale desde a primeira, e “desviar” ali vira página completa.</p>
      </Help>
      {pending.error && (
        <div className="banner err"><span>Ainda não dá para publicar: {pending.error}</span></div>
      )}
      <div className={disc.discarded.length > 0 ? 'banner err' : 'banner info'} data-testid="rule-discards">
        <span>
          {disc.version === null
            ? 'Nada foi publicado ainda.'
            : <>No ar agora: <b>{disc.loaded}</b> de {disc.total} regra(s) em uso{disc.discarded.length > 0 ? <>, <b>{disc.discarded.length}</b> descartada(s): {disc.discarded.join(' · ')}</> : ', nenhuma descartada'}.</>}
        </span>
      </div>
      <div className="card">
        <RulesTable initial={view} editable={admin} />
      </div>
      {admin && (
        <div className="card">
          <h2>Criar uma regra</h2>
          <RuleBuilder action={createRuleAction} domains={domains.map((d) => d.host)} />
        </div>
      )}
    </>
  );
}
