import { AI_ROBOTS_TOKENS } from '@desvio/core';

/** Avisos que pedem aos robôs para não usar a página em treino nem em respostas de IA. */
export const AI_SHIELD_HEADERS: Readonly<Record<string, string>> = {
  'x-robots-tag': 'noai, noimageai',
  'content-signal': 'search=yes, ai-train=no, ai-input=no',
};

/**
 * robots.txt dos domínios próprios: mantém o que a origem já publica e acrescenta um bloco
 * `Disallow: /` para cada robô de IA conhecido. Robôs de anúncio não entram na lista.
 */
export function aiRobotsTxt(origin: string | null): string {
  const rules = AI_ROBOTS_TOKENS.map((t) => `User-agent: ${t}\nDisallow: /`).join('\n\n');
  const head = '# Bloqueio de robôs de IA (Escudo anti-IA)\n';
  const base = (origin ?? '').trim();
  return `${base ? `${base}\n\n` : ''}${head}${rules}\n`;
}

/** Páginas HTML dos seus domínios ganham os avisos no cabeçalho; outros tipos de resposta passam intactos. */
export function withAiShield(res: Response): Response {
  if (!(res.headers.get('content-type') ?? '').toLowerCase().includes('text/html')) return res;
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(AI_SHIELD_HEADERS)) out.headers.set(k, v);
  return out;
}
