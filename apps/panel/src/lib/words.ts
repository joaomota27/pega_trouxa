/**
 * Vocabulário do painel: tudo que é termo técnico (campo de config, motivo da decisão, entidade de
 * auditoria) vira português simples aqui, num lugar só. O dado cru continua disponível em detalhes.
 */
import { DEVICE_LABEL, LIBRARY_LABEL, FIELD_LABEL, OP_LABEL, ORIGIN_LABEL, KNOWN_ASNS, ACTION_LABEL, type ActionName } from './rule-builder';

/** Campo da config publicada → nome que a pessoa entende. Chave sem entrada aparece como veio. */
const PATH_LABEL: Record<string, string> = {
  version: 'Versão da configuração',
  ownHosts: 'Seus sites',
  safeHosts: 'Domínios de página segura',
  recoveryUrl: 'Página de recuperação',
  rules: 'Regras ativas',
  aiPolicy: 'O que fazer com robôs de IA',
  rateLimitAt: 'Chance de robô para frear o acesso',
  rateLimitPerMin: 'Acessos por minuto para quem for freado',
  datacenterAsns: 'Redes de servidor/nuvem',
  ownIps: 'Seus IPs (nunca desviar)',
  ownAsns: 'Suas redes (nunca desviar)',
  clientIps: 'IPs de clientes (nunca desviar)',
  clientAsns: 'Redes de clientes (nunca desviar)',
  snippetCurrentVersion: 'Versão atual do código (snippet)',
  snippetMinVersion: 'Versão mínima do código (snippet)',
  'allocation.globalPct': 'Quanto desviar (geral)',
  'allocation.paused': 'Desvio pausado',
  'allocation.hourlyCap': 'Máximo de desvios por hora',
  'allocation.ttlSec': 'Tempo que lembramos do visitante (segundos)',
  'allocation.epoch': 'Sorteio dos visitantes (nº do reset)',
};

const SIGNAL_LABEL: Record<string, string> = {
  asn_datacenter: 'Rede de servidor ou nuvem',
  ua_automation: 'Navegador de automação conhecido',
  hints_missing: 'Faltam dados do navegador (Client Hints)',
  hints_inconsistent: 'Dados do navegador não batem com o tipo informado',
  lang_missing: 'Sem idioma informado',
  headers_minimal: 'Acesso feito por ferramenta, não por navegador',
  webdriver: 'Navegador controlado por programa',
  no_plugins: 'Navegador sem plugins',
  no_touch: 'Celular sem tela de toque',
  gpu_fail: 'Falha ao desenhar gráficos (canvas/WebGL)',
  tz_mismatch: 'Fuso horário não bate com o IP',
  lang_mismatch: 'Idioma não bate com o que o navegador informa',
  interaction: 'Ninguém mexeu na página em 4 s',
  subresources: 'Imagens e arquivos da página não carregaram em 2 s',
};

export const signalLabel = (n: string): string => SIGNAL_LABEL[n] ?? n;

/** `allocation.originPct.meta` → "Quanto desviar · Meta"; `weights.webdriver` → "Peso: …". */
export function pathLabel(path: string): string {
  const known = PATH_LABEL[path];
  if (known) return known;
  if (path.startsWith('allocation.originPct.')) {
    const o = path.slice('allocation.originPct.'.length);
    return `Quanto desviar · ${ORIGIN_LABEL[o] ?? o}`;
  }
  if (path === 'allocation.originPct') return 'Quanto desviar por origem';
  if (path.startsWith('safePages.')) return `Página segura · ${path.slice('safePages.'.length)}`;
  if (path === 'safePages') return 'Páginas seguras';
  if (path.startsWith('weights.')) return `Peso do sinal: ${signalLabel(path.slice('weights.'.length))}`;
  return path;
}

/** Valor da config em texto curto, sem aspas de JSON. */
export function valueText(path: string, v: unknown): string {
  if (v === undefined || v === null) return '—';
  if (typeof v === 'boolean') return v ? 'sim' : 'não';
  if (path === 'allocation.globalPct' || path.startsWith('allocation.originPct')) return `${v}%`;
  if (path === 'allocation.ttlSec' && typeof v === 'number') return `${Math.round((v / 3600) * 100) / 100} h`;
  if (path === 'aiPolicy') return ({ block: 'bloquear', rate_limit: 'frear', allow: 'permitir' } as Record<string, string>)[String(v)] ?? String(v);
  if (path === 'rules' && Array.isArray(v)) return `${v.length} regra(s)`;
  if (Array.isArray(v)) return v.length === 0 ? '(vazio)' : v.join(', ');
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}

/** Decisão do edge em palavras. */
export const DECISION_LABEL: Record<string, string> = {
  COMPLETA: 'Página completa',
  ENCAMINHAR: 'Desviado',
  REDUZIDA: 'Página segura',
};

/** O que o edge fez com a requisição. */
export const EDGE_ACTION_LABEL: Record<string, string> = {
  served: 'servida',
  redirected: 'desviada',
  blocked: 'bloqueada',
  rate_limited: 'freada',
  reduced: 'página segura',
};

/** Motivo da decisão em frase curta. Chave desconhecida volta como veio. */
const REASON_LABEL: Record<string, string> = {
  own_host: 'Era o seu próprio site',
  first_hit: 'Primeira visita (sempre página completa)',
  rule: 'Uma regra sua mandou',
  alloc_hit: 'Entrou na parcela desviada',
  bucket_out: 'Ficou fora da parcela desviada',
  alloc_paused: 'Desvio pausado',
  hourly_cap: 'Atingiu o máximo de desvios por hora',
  allowlist: 'Está na lista de isentos',
  ai_crawler: 'Robô de IA identificado',
  ai_policy: 'Robô de IA: mandado para a página segura',
  score_rate_limit: 'Parece robô: acesso freado',
  ledger_error: 'Falha na memória de visitantes (Upstash): página completa por segurança',
  no_destination: 'Sem página de recuperação configurada',
  variant_unavailable: 'Sem versão reduzida: página completa (registro antigo)',
  safe_unavailable: 'Sem página segura cadastrada para este site: página completa',
  safe_score: 'Parece ferramenta (nota alta): mandado para a página segura',
  preview: 'Visão de teste sua (?__v=): ignorou as regras',
  none: 'Nenhum motivo especial',
};
export const reasonLabel = (r: string | null | undefined): string => (r ? (REASON_LABEL[r] ?? r) : '—');

/** Entidade e ação de auditoria. */
export const ENTITY_LABEL: Record<string, string> = {
  settings: 'Configurações',
  domain: 'Site',
  rule: 'Regra',
  config: 'Publicação',
  retention: 'Guarda do histórico',
  user: 'Usuário',
};
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  create: 'criou',
  update: 'alterou',
  delete: 'removeu',
  publish: 'publicou',
  reset_buckets: 'sorteou os visitantes de novo',
};

/** Condição de regra (JSON publicado) → frase "país for igual a Brasil E …". */
export function describeCondition(cond: unknown, countryName?: (code: string) => string | undefined, scope?: string | null): string {
  const leaf = (c: unknown): string => {
    const o = c as { field?: string; op?: string; value?: unknown };
    if (!o || typeof o.field !== 'string' || typeof o.op !== 'string') return '?';
    const f = FIELD_LABEL[o.field as keyof typeof FIELD_LABEL] ?? o.field;
    const op = OP_LABEL[o.op as keyof typeof OP_LABEL] ?? o.op;
    const one = (v: unknown): string => {
      const s = String(v);
      if (o.field === 'origin') return ORIGIN_LABEL[s] ?? s;
      if (o.field === 'device') return DEVICE_LABEL[s] ?? s;
      if (o.field === 'library') return LIBRARY_LABEL[s] ?? s;
      if (o.field === 'asn') return KNOWN_ASNS.find((a) => String(a.asn) === s)?.label ?? `AS${s}`;
      if (o.field === 'country') return countryName?.(s) ?? s;
      if (o.field === 'path') return `“${s}”`;
      return s;
    };
    if (o.field === 'library' && (o.op === 'exists' || o.op === 'missing')) return o.op === 'exists' ? 'o visitante vier de uma biblioteca de anúncios' : 'o visitante não vier de biblioteca de anúncios';
    if (o.op === 'exists' || o.op === 'missing') return `${f.toLowerCase()} ${op}`;
    const val = Array.isArray(o.value) ? o.value.map(one).join(' ou ') : one(o.value);
    return `${f.toLowerCase()} ${op} ${val}`;
  };
  const g = cond as { all?: unknown[]; any?: unknown[] };
  const where = scope ? ` (só em ${scope} e abaixo)` : '';
  if (g && Array.isArray(g.all)) return g.all.map(leaf).join(' E ') + where;
  if (g && Array.isArray(g.any)) return g.any.map(leaf).join(' OU ') + where;
  return leaf(cond) + where;
}

export const actionText = (a: string): string => ACTION_LABEL[a as ActionName]?.toLowerCase() ?? a;

/** Por que o cloaker mandou o clique para a oferta ou para a página segura. */
const CLOAK_CODE_LABEL: Record<string, string> = {
  campaign_paused: 'A campanha não estava ativa',
  plan_limit: 'Limite de cliques do plano atingido',
  block_ip: 'IP bloqueado na campanha',
  block_asn: 'Rede bloqueada na campanha',
  block_country: 'País bloqueado na campanha',
  block_ua: 'Navegador bloqueado na campanha',
  reviewer_ua: 'Navegador de revisor (Meta, Google, TikTok)',
  reviewer_referer: 'Veio de um revisor ou da biblioteca de anúncios',
  spy_ua: 'Ferramenta de espionagem de anúncios',
  spy_referer: 'Link de ferramenta de espionagem',
  spy_asn: 'Rede de datacenter usada por espiões',
  bot_ai: 'Robô de IA (GPTBot, ClaudeBot e afins)',
  no_ad_marker: 'Acesso sem marca de anúncio (link direto ou copiado)',
  bot_headless: 'Robô sem tela (headless)',
  bot_ua: 'Navegador automatizado',
  bot_no_ua: 'Acesso sem identificação de navegador',
  emulated_mobile: 'Celular emulado no computador',
  referer_library: 'Veio da biblioteca de anúncios',
  filter_country: 'Fora do país permitido',
  filter_language: 'Fora do idioma permitido',
  filter_device: 'Aparelho diferente do escolhido',
  filter_vpn: 'VPN ou rede de nuvem',
  split: 'Sorteio do teste A/B',
  default: 'Cliente comum (sem motivo para esconder)',
  fail_open: 'Erro inesperado: mostrou a oferta por segurança',
};
export const cloakCodeLabel = (c: string | null | undefined): string => (c ? (CLOAK_CODE_LABEL[c] ?? c) : '—');
