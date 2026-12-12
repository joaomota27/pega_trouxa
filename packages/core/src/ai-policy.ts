import type { NormalizedClient } from './normalize';
import { isCrawlerUa } from './allowlist';
import type { PolicyAction } from './types';

/**
 * Crawlers de IA bloqueáveis por identidade. Bytespider (ByteDance) NÃO está aqui de
 * propósito: está em PLATFORM_UA (allowlist), porque o mesmo UA pode ser o revisor de
 * anúncios do TikTok e o edge responde 403/429 a bloqueio e rate limit.
 */
export const AI_CRAWLERS: ReadonlyArray<readonly [string, RegExp]> = [
  ['GPTBot', /gptbot/],
  ['ChatGPT-User', /chatgpt-user/],
  ['OAI-SearchBot', /oai-searchbot/],
  ['ClaudeBot', /claudebot|claude-web|anthropic-ai/],
  ['PerplexityBot', /perplexity/],
  ['CCBot', /ccbot/],
  ['Amazonbot', /amazonbot/],
  ['Meta-ExternalAgent', /meta-externalagent|meta-externalfetcher/],
  ['Applebot-Extended', /applebot-extended/],
  ['Cohere', /cohere-ai/],
  ['Diffbot', /diffbot/],
];

export function detectAiCrawler(uaNorm: string): string | null {
  for (const [name, re] of AI_CRAWLERS) if (re.test(uaNorm)) return name;
  return null;
}

export interface PolicyConfig {
  /** o que fazer com crawler de IA identificado */
  aiPolicy: PolicyAction;
  /** score a partir do qual a requisição sofre rate limit (padrão 70) */
  rateLimitAt: number;
}

/**
 * Bloqueio por identidade de crawler de IA. Roda ANTES da allowlist: ASN de plataforma
 * (ex.: GPTBot em AS15169) ou IP de cliente nunca isenta bloqueio. Exceção única: UA que
 * também é de plataforma (ver abaixo).
 */
export function aiBlock(c: NormalizedClient, cfg: PolicyConfig): PolicyVerdict | null {
  // UA de plataforma (AdsBot-Google, TikTokSpider, facebookexternalhit…) vence qualquer
  // casamento com a lista de IA: revisor de anúncio nunca é bloqueado por nome.
  if (isCrawlerUa(c.ua)) return null;
  const crawler = detectAiCrawler(c.uaNorm);
  return crawler && cfg.aiPolicy === 'block'
    ? { action: 'block', reason: 'ai_crawler', crawler }
    : null;
}

export interface PolicyVerdict {
  action: PolicyAction;
  reason: 'none' | 'ai_crawler' | 'score_rate_limit';
  crawler: string | null;
}

/**
 * Política separada da decisão de conteúdo. Score alto nunca bloqueia:
 * só rate limit. Bloqueio é exclusivo de crawler de IA identificado e configurado.
 */
export function evaluatePolicy(
  c: NormalizedClient,
  score: number,
  cfg: PolicyConfig,
): PolicyVerdict {
  const crawler = detectAiCrawler(c.uaNorm);
  if (crawler && cfg.aiPolicy !== 'allow') {
    return { action: cfg.aiPolicy, reason: 'ai_crawler', crawler };
  }
  if (score >= cfg.rateLimitAt) {
    return { action: 'rate_limit', reason: 'score_rate_limit', crawler };
  }
  return { action: 'allow', reason: 'none', crawler };
}
