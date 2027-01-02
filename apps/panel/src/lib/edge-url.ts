import { env } from './env';

/**
 * Endereço público do edge usado no painel (link das campanhas sem domínio e código do guard/snippet).
 * Vale o que estiver salvo em "Meus sites e código"; sem valor, cai no EDGE_URL do servidor.
 */
export function publicEdgeUrl(settings: Record<string, unknown>): string | null {
  const v = settings['edgePublicUrl'];
  if (typeof v === 'string' && v.trim() !== '') return v.trim().replace(/\/+$/, '');
  return env.edgeUrl();
}
