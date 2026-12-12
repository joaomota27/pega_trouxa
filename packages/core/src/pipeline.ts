import { classifyAdLibrary } from './ad-library';
import { allocate, takeCap, type AllocResult } from './allocation';
import { checkAllowlist } from './allowlist';
import { aiBlock, evaluatePolicy, type PolicyVerdict } from './ai-policy';
import { isOwnHost, isRecoveryHost, makeRcid, rcidFromSearch } from './clone';
import { safePageFor, type DesvioConfig } from './config';
import { serverFingerprint } from './fingerprint';
import { inputHash } from './input-hash';
import { LedgerError, type Ledger, type LedgerErrorCode } from './ledger';
import { deviceOf, normalize } from './normalize';
import { firstMatchingRule, inScope } from './rule-eval';
import { classifyOrigin, type TrafficOrigin } from './traffic-origin';
import { buildRecoveryUrl, buildRedirectUrl, hopsOf, MAX_HOPS, previewOf } from './params';
import { scorePhase1, type SignalName } from './score';
import type { Decision, Origin, Reason, RequestInput } from './types';

/** Registro completo de uma decisão: tudo que o log e o replay precisam. */
export interface DecisionRecord {
  requestId: string;
  ts: number;
  /** host, caminho e query da requisição (path sem query; search com "?" ou "") */
  host: string;
  path: string;
  search: string;
  /** destino do 302; só existe quando a decisão é ENCAMINHAR */
  location: string | null;
  /**
   * id do clique recuperado, chave de junção com beacon_log.rc. Duas origens, mesmo formato:
   * ENCAMINHAR (gerado aqui, o mesmo da location) ou CHEGADA no host de recuperação com rcid
   * válido na query (adotado do snippet). Obrigatório em ENCAMINHAR; opcional nas demais.
   */
  rcid: string | null;
  /** sha256 da entrada; o replay confere antes de reexecutar */
  inputHash: string;
  decision: Decision;
  reason: Reason;
  /** regra disparada (allowlist) ou etapa que decidiu */
  rule: string;
  origin: Origin;
  /** origem do tráfego (meta, google, tiktok, outros) pelos parâmetros da URL; entra na alocação e nas regras */
  trafficOrigin: TrafficOrigin;
  fp: string;
  policy: PolicyVerdict;
  /**
   * false = o veredito `policy` diz rate_limit mas uma regra ativa isentou esta requisição: o edge
   * NÃO aplica o 429. O veredito fica registrado como foi (nada de reescrever para allow).
   */
  rateLimitApplied: boolean;
  score: number;
  scorePhase: 1 | 2;
  signals: Partial<Record<SignalName, number>>;
  bucket: number | null;
  effectivePct: number | null;
  /** observações do ledger; `error` traz o código quando o ledger falhou */
  obs: { touch: 'new' | 'returning' | null; capCount: number | null; error?: LedgerErrorCode; ruleId?: string };
  configVersion: string;
}

/** Destino do 302, ou null se o recoveryUrl não for um https parseável. Nunca lança. */
function safeRecoveryLocation(go: string, search: string, rcid: string): string | null {
  try {
    if (new URL(go).protocol !== 'https:') return null;
    return buildRecoveryUrl(go, search, rcid);
  } catch {
    return null;
  }
}

function sameHostAndPath(loc: string, host: string, path: string): boolean {
  try {
    const a = new URL(loc);
    const b = new URL(`https://${host}${path.startsWith('/') ? '' : '/'}${path}`);
    const norm = (h: string) => h.toLowerCase().replace(/^www\./, '');
    return norm(a.hostname) === norm(b.hostname) && a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '');
  } catch {
    return false;
  }
}

/** Score a partir do qual a visita é tratada como ferramenta e recebe a página segura já no 1º hit. */
export const SAFE_SCORE = 85;

/**
 * REDUZIDA = página segura: 302 para a `safe_url` do domínio. Nunca consome teto, nunca leva rcid, nunca é 429.
 * Sem `safe_url` para o host: COMPLETA com `reason: safe_unavailable` (nunca 404, nunca 403).
 * Quem chega aqui já saiu das etapas de plataforma e allowlist: plataforma de anúncio NUNCA passa por esta função.
 */
function safeDecision(
  ctx: object,
  cfg: DesvioConfig,
  host: string,
  reason: 'ai_policy' | 'safe_score' | 'preview' | 'rule',
  rule: string,
  obs: DecisionRecord['obs'],
): DecisionRecord {
  const base = { ...(ctx as DecisionRecord), rateLimitApplied: false };
  const page = safePageFor(cfg, host);
  if (page === null) return { ...base, decision: 'COMPLETA', reason: 'safe_unavailable', rule: `${rule}:safe_unavailable`, obs };
  return { ...base, rcid: null, location: page, decision: 'REDUZIDA', reason, rule, obs };
}

/**
 * REDIRECIONAR: 302 para o destino da própria regra, com os parâmetros de campanha. Fica registrado como
 * ENCAMINHAR (o log exige rcid e location nele; o rcid fica só no registro, não vai na URL).
 * Não consome o teto por hora nem é parado pela pausa da alocação: é roteamento escolhido pelo operador.
 * Destino inválido (só possível com config adulterada) abre para COMPLETA.
 */
function redirectDecision<T extends object>(
  ctx: T,
  hit: { id: string; target?: string },
  search: string,
  input: RequestInput,
  obs: DecisionRecord['obs'],
): DecisionRecord {
  const loc = hit.target ? buildRedirectUrl(hit.target, search) : null;
  const base = ctx as unknown as DecisionRecord;
  // Destino = a própria página que está sendo acessada: redirecionar seria um salto inútil (e um laço de 1 passo).
  if (loc !== null && sameHostAndPath(loc, input.host, input.path)) {
    return { ...base, decision: 'COMPLETA', reason: 'rule', rule: `rule:${hit.id}:same_page`, obs };
  }
  if (loc === null) return { ...base, decision: 'COMPLETA', reason: 'no_destination', rule: `rule:${hit.id}:no_destination`, obs };
  return { ...base, rcid: makeRcid(input.ts, input.requestId), location: loc, decision: 'ENCAMINHAR', reason: 'rule', rule: `rule:${hit.id}`, obs };
}

/**
 * Pipeline fixo, curto-circuito no primeiro match:
 * normalize → fingerprint → crawler de IA (página segura) → allowlist (plataforma e própria: COMPLETA) → score ≥ SAFE_SCORE
 * (página segura, 1º hit) → regras → rate → alocação (só clone, só retorno) → COMPLETA.
 * Regras, depois do score (a condição pode use `score`) e antes do rate limit (regra que casa
 * isenta de 429). Origem clone: só no RETORNO do fingerprint (o 1º hit é sempre COMPLETA; protege
 * o comprador do clone). Origem own: no 1º hit também e sem ledger; ENCAMINHAR vira COMPLETA
 * (`rule:<id>:own`, sem teto) e nunca há 429.
 * Fase 1: produz COMPLETA ou ENCAMINHAR. Política de bot nunca altera o conteúdo.
 * Só LedgerError abre para COMPLETA; qualquer outro erro na alocação é bug e propaga.
 */
export async function decide(
  input: RequestInput,
  cfg: DesvioConfig,
  ledger: Ledger,
): Promise<DecisionRecord> {
  const c = normalize(input.headers);
  const fp = serverFingerprint(c, input.ip);
  const origin: Origin = isOwnHost(input.host, cfg.ownHosts) ? 'own' : 'clone';
  const q = input.path.indexOf('?');

  const base = {
    requestId: input.requestId,
    ts: input.ts,
    host: input.host,
    path: q < 0 ? input.path : input.path.slice(0, q),
    search: q < 0 ? '' : input.path.slice(q),
    location: null as string | null,
    // Chegada no host de recuperação com rcid válido: adota ANTES de qualquer retorno, para
    // que bloqueio, allowlist e own_host também gravem o rcid. Inválido é ignorado.
    rcid: (isRecoveryHost(input.host, cfg.recoveryUrl) ? rcidFromSearch(q < 0 ? '' : input.path.slice(q)) : null) as
      | string
      | null,
    inputHash: await inputHash(input),
    origin,
    trafficOrigin: classifyOrigin(input.path.indexOf('?') < 0 ? '' : input.path.slice(input.path.indexOf('?'))),
    fp,
    configVersion: cfg.version,
    rateLimitApplied: true,
  };
  const noObs = { touch: null, capCount: null } as const;
  const allowPolicy: PolicyVerdict = { action: 'allow', reason: 'none', crawler: null };

  // 1) Política de bloqueio (crawler de IA) vem ANTES da allowlist: a allowlist decide
  //    só alocação e rate limit, nunca conteúdo nem bloqueio.
  const blocked = aiBlock(c, cfg);
  if (blocked) {
    // Crawler de IA identificado: página segura (ou COMPLETA se o domínio não tem uma). Nunca 403.
    return safeDecision(
      { ...base, policy: blocked, score: 0, scorePhase: 1, signals: {}, bucket: null, effectivePct: null },
      cfg,
      input.host,
      'ai_policy',
      'ai_policy_safe',
      noObs,
    );
  }

  // 2) Allowlist: isenta de score, rate limit e alocação. Não toca o ledger.
  const allow = checkAllowlist(input, c.ua, cfg);
  if (allow.hit) {
    return {
      ...base,
      decision: 'COMPLETA',
      reason: 'allowlist',
      rule: allow.rule ?? 'allowlist',
      policy: allowPolicy,
      score: 0,
      scorePhase: 1,
      signals: {},
      bucket: null,
      effectivePct: null,
      obs: noObs,
    };
  }

  // 3) Score e rate limit.
  const sc = scorePhase1(
    c,
    {
      headers: input.headers,
      asn: input.asn,
      ipTimezone: input.ipTimezone,
      datacenterAsns: cfg.datacenterAsns,
    },
    cfg.weights,
  );
  const policy = evaluatePolicy(c, sc.score, cfg);
  const scored = { score: sc.score, scorePhase: sc.phase, signals: sc.signals, policy };

  // 4) Score alto = ferramenta: página segura JÁ NO 1º HIT, em qualquer origem. Plataformas e allowlist saíram acima.
  //    O 1º hit "sempre completo" vale só para humano (score abaixo do limiar).
  if (sc.score >= SAFE_SCORE) {
    return safeDecision({ ...base, ...scored, bucket: null, effectivePct: null }, cfg, input.host, 'safe_score', 'safe_score', noObs);
  }

  // Regras da requisição. `dvr` conta os saltos do sistema (recuperação e REDIRECIONAR): com MAX_HOPS feitos,
  // as REDIRECIONAR não valem mais (evita laço entre domínios seus).
  const ruleRow = { country: input.country, asn: input.asn, host: input.host, path: base.path, score: sc.score, origin: base.trafficOrigin, device: deviceOf(c), library: classifyAdLibrary(input.headers['referer'], q < 0 ? '' : input.path.slice(q)) };
  const hopsDone = hopsOf(base.search) >= MAX_HOPS;
  // Escopo por caminho: regra com `scope` só entra onde o caminho está dentro dele.
  const rules = cfg.rules.filter((r) => inScope(r.scope, base.path) && !(hopsDone && r.action === 'REDIRECIONAR'));

  if (origin === 'own') {
    // Regras valem também no próprio site, e aqui TAMBÉM no 1º hit (sem ledger: é o espião quem
    // chega no original; o comprador do clone só é protegido pela regra de 1º hit na origem clone,
    // e o preview de plataforma já saiu pela allowlist/ASN antes de chegar aqui).
    // O próprio site nunca leva 429: rateLimitApplied é false em toda decisão own.
    const own = { ...base, ...scored, rateLimitApplied: false, bucket: null, effectivePct: null };
    // Visão de teste do operador (`?__v=`): só no próprio host, antes das regras. Plataformas e crawlers de IA já saíram acima.
    const pv = previewOf(base.search);
    if (pv !== null) {
      const o = { touch: null, capCount: null } as const;
      if (pv === 1) return { ...own, decision: 'COMPLETA', reason: 'preview', rule: 'preview:full', obs: o };
      return safeDecision(own, cfg, input.host, 'preview', 'preview:reduced', o);
    }
    const hit = firstMatchingRule(rules, ruleRow);
    if (!hit) return { ...own, decision: 'COMPLETA', reason: 'own_host', rule: 'own_host', obs: noObs };
    const obs = { touch: null, capCount: null, ruleId: hit.id };
    // REDIRECIONAR tem destino próprio (da regra): vale no próprio site, sem teto e sem pausa da alocação.
    if (hit.action === 'REDIRECIONAR') return redirectDecision(own, hit, base.search, input, obs);
    // ENCAMINHAR não tem destino no próprio site e não toca o teto: vira COMPLETA.
    if (hit.action === 'ENCAMINHAR') return { ...own, decision: 'COMPLETA', reason: 'rule', rule: `rule:${hit.id}:own`, obs };
    if (hit.action === 'REDUZIDA') return safeDecision(own, cfg, input.host, 'rule', `rule:${hit.id}`, obs);
    return { ...own, decision: 'COMPLETA', reason: 'rule', rule: `rule:${hit.id}`, obs };
  }

  let a: AllocResult;
  try {
    // touch ANTES das regras: sem ele não há como saber se é o 1º hit.
    const touch = await ledger.touch(fp, cfg.allocation.ttlSec);
    const hit = touch === 'returning' ? firstMatchingRule(rules, ruleRow) : null;
    if (hit) {
      // Regra que casa isenta do rate limit, como a allowlist, mas o veredito fica como foi
      // (policy intacta) e `rateLimitApplied: false` diz ao edge para não aplicar o 429.
      // Bloqueio de IA já passou: nunca chega aqui.
      const ruled = { ...base, ...scored, rateLimitApplied: false, bucket: null, effectivePct: null };
      const obs = { touch, capCount: null as number | null, ruleId: hit.id };
      if (hit.action === 'REDIRECIONAR') return redirectDecision(ruled, hit, base.search, input, obs);
      if (hit.action === 'ENCAMINHAR') {
        // Ordem de degradação: pausa → sem destino → teto por hora. Bucket é ignorado de propósito.
        if (cfg.allocation.paused) {
          return { ...ruled, decision: 'COMPLETA', reason: 'alloc_paused', rule: `rule:${hit.id}:paused`, obs };
        }
        const rid = makeRcid(input.ts, input.requestId);
        const loc = safeRecoveryLocation(cfg.recoveryUrl, base.search, rid);
        if (loc === null) return { ...ruled, decision: 'COMPLETA', reason: 'no_destination', rule: `rule:${hit.id}:no_destination`, obs };
        const cap = await takeCap(origin, input.ts, cfg.allocation, ledger);
        obs.capCount = cap.capCount;
        if (cap.over) return { ...ruled, decision: 'COMPLETA', reason: 'hourly_cap', rule: `rule:${hit.id}:hourly_cap`, obs };
        return { ...ruled, rcid: rid, location: loc, decision: 'ENCAMINHAR', reason: 'rule', rule: `rule:${hit.id}`, obs };
      }
      if (hit.action === 'REDUZIDA') return safeDecision(ruled, cfg, input.host, 'rule', `rule:${hit.id}`, obs);
      return { ...ruled, decision: 'COMPLETA', reason: 'rule', rule: `rule:${hit.id}`, obs };
    }
    a = await allocate({ fp, nowMs: input.ts, origin, touch, originPct: cfg.allocation.originPct?.[base.trafficOrigin] }, cfg.allocation, ledger);
  } catch (e) {
    if (!(e instanceof LedgerError)) throw e;
    // Ledger fora: abre para COMPLETA, nunca redireciona às cegas.
    return {
      ...base,
      ...scored,
      decision: 'COMPLETA',
      reason: 'ledger_error',
      rule: `alloc:ledger_error:${e.code}`,
      bucket: null,
      effectivePct: null,
      obs: { touch: null, capCount: null, error: e.code },
    };
  }
  // ENCAMINHAR só ocorre em origem clone, nunca no host de recuperação (config exige que seja próprio).
  let rcid: string | null = null;
  let location: string | null = null;
  if (a.decision === 'ENCAMINHAR') {
    rcid = makeRcid(input.ts, input.requestId);
    location = safeRecoveryLocation(cfg.recoveryUrl, base.search, rcid);
    if (location === null) {
      // Nunca 302 sem destino: sem https utilizável o visitante recebe a página completa.
      return {
        ...base,
        ...scored,
        rcid: null,
        decision: 'COMPLETA',
        reason: 'no_destination',
        rule: 'recovery:no_destination',
        bucket: a.bucket,
        effectivePct: a.effectivePct,
        obs: { touch: a.touch, capCount: a.capCount },
      };
    }
  }
  return {
    ...base,
    ...scored,
    rcid,
    location,
    decision: a.decision,
    reason: a.reason,
    rule: `alloc:${a.reason}`,
    bucket: a.bucket,
    effectivePct: a.effectivePct,
    obs: { touch: a.touch, capCount: a.capCount },
  };
}
