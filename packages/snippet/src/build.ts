import { normalizeHost, snippetHash } from '@desvio/core';
import { transformSync } from 'esbuild';
import { LOCK_SOURCE } from './lock-source.generated';

export const MAX_BYTES = 1250;

export interface SnippetOptions {
  /** https://edge.exemplo.com (origem absoluta; relativa resolveria contra o clone) */
  edge: string;
  /** slug da campanha */
  camp: string;
  v: number;
  /** hostnames próprios; subdomínios são cobertos pelo sufixo */
  ownHosts: string[];
}

export interface SnippetBuild {
  code: string;
  bytes: number;
  tag: string;
}

function assertOptions(o: SnippetOptions): void {
  const edge = new URL(o.edge);
  if (edge.protocol !== 'https:' || edge.pathname !== '/' || edge.search || edge.hash || o.edge.endsWith('/')) {
    throw new Error('edge: use https://host sem barra final, caminho ou query');
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(o.camp)) throw new Error('camp: slug inválido');
  if (!Number.isInteger(o.v) || o.v < 1) throw new Error('v: inteiro >= 1');
  if (o.ownHosts.length === 0) throw new Error('ownHosts: vazio');
}

export function buildSnippet(o: SnippetOptions): SnippetBuild {
  assertOptions(o);
  const own = [...new Set(o.ownHosts.map(normalizeHost).map(snippetHash))];
  const out = transformSync(LOCK_SOURCE, {
    loader: 'ts',
    minify: true,
    target: 'es2020',
    define: {
      EDGE: JSON.stringify(o.edge),
      CAMP: JSON.stringify(o.camp),
      V: String(o.v),
      OWN: JSON.stringify(own.join(',')),
    },
  });
  const code = out.code.trim();
  const bytes = Buffer.byteLength(code, 'utf8');
  if (bytes > MAX_BYTES) throw new Error(`snippet com ${bytes} bytes; limite ${MAX_BYTES}`);
  return { code, bytes, tag: `<script>${code}</script>` };
}
