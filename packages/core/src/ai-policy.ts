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
  ['ChatGPT Agent', /chatgpt[\s_-]?agent/],
  ['OpenAI Operator', /openai[\s_-]?operator/],
  ['ClaudeBot', /claudebot/],
  ['Claude-User', /claude-user/],
  ['Claude-SearchBot', /claude-searchbot/],
  ['Claude-Web', /claude-web|anthropic-ai/],
  ['Claude-Code', /claude-code|claude-agent/],
  ['PerplexityBot', /perplexitybot/],
  ['Perplexity-User', /perplexity-user/],
  ['Gemini', /gemini-deep-research|google-gemini|googleagent-|google-agent|notebooklm/],
  ['CCBot', /ccbot/],
  ['Amazonbot', /amazonbot/],
  ['Meta-ExternalAgent', /meta-externalagent|meta-externalfetcher/],
  ['Applebot-Extended', /applebot-extended/],
  ['Cohere', /cohere-ai|cohere-training/],
  ['Diffbot', /diffbot/],
  ['DeepSeekBot', /deepseekbot/],
  ['DoubaoBot', /doubaobot/],
  ['ERNIEBot', /erniebot/],
  ['HunyuanBot', /hunyuan/],
  ['QwenBot', /qwenbot/],
  ['KimiBot', /kimibot|kimi-agent|kimi-searchbot|kimi-user|moonshotbot/],
  ['MistralAI', /mistralai/],
  ['GrokBot', /grok ?bot|xai-grok|grokappandroid/],
  ['YouBot', /youbot/],
  ['AI2Bot', /ai2bot/],
  ['Omgilibot', /omgilibot|omgili/],
  ['ImagesiftBot', /imagesiftbot/],
  ['Timpibot', /timpibot/],
  ['Kangaroo Bot', /kangaroo ?bot/],
  ['Webzio-Extended', /webzio-extended/],
  ['PanguBot', /pangubot/],
  ['FirecrawlAgent', /firecrawlagent|firecrawl/],
  ['TavilyBot', /tavilybot/],
  ['ExaBot', /exabot|exasearchbot|exauser/],
  ['LinkupBot', /linkupbot/],
  ['QueritBot', /queritbot|querit-search/],
  ['MiniMaxAgent', /minimaxagent/],
  ['Manus-User', /manus-user/],
  ['Cursor', /cursor/],
  ['DuckAssistBot', /duckassistbot/],
  ['Scrapy', /scrapy/],
];

/**
 * Nomes que vão no robots.txt dos seus domínios (Escudo anti-IA), um bloco `Disallow: /` cada.
 * Inclui tokens que só existem no robots.txt (Google-Extended, Applebot-Extended) e nomes
 * comerciais dos agentes. Bytespider fica de fora pelo mesmo motivo da lista acima.
 */
export const AI_ROBOTS_TOKENS: readonly string[] = [
  'GPTBot', 'ChatGPT-User', 'OAI-SearchBot', 'ChatGPT Agent', 'OpenAI Operator',
  'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'Claude-Web', 'Claude-Code', 'anthropic-ai',
  'PerplexityBot', 'Perplexity-User', 'CCBot', 'Amazonbot', 'Cohere-ai', 'Diffbot',
  'Meta-ExternalAgent', 'Meta-ExternalFetcher', 'Applebot-Extended', 'Google-Extended',
  'Gemini-Deep-Research', 'Google-Gemini-CLI', 'Google-GeminiNotebook', 'GoogleAgent-URLContext', 'NotebookLM',
  'DeepSeekBot', 'DoubaoBot', 'ERNIEBot', 'HunyuanBot', 'QwenBot', 'KimiBot', 'MistralAI-User', 'GrokBot',
  'YouBot', 'AI2Bot', 'Omgilibot', 'ImagesiftBot', 'Timpibot', 'Kangaroo Bot', 'Webzio-Extended', 'PanguBot',
  'FirecrawlAgent', 'TavilyBot', 'ExaBot', 'LinkupBot', 'QueritBot', 'MiniMaxAgent', 'Manus-User', 'Cursor', 'Scrapy',
  'DuckAssistBot',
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
