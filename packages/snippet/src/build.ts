import { normalizeHost, snippetHash } from '@desvio/core';
import { transformSync } from 'esbuild';
import { LEGACY_LOCK_SOURCE } from './lock-legacy.generated';
import { LOCK_SOURCE } from './lock-source.generated';

export const MAX_BYTES = 1400;

interface CommonOptions {
  /** https://edge.exemplo.com (origem absoluta; relativa resolveria contra o clone) */
  edge: string;
  v: number;
  /** hostnames próprios; subdomínios são cobertos pelo sufixo */
  ownHosts: string[];
}

/** Guard de clone: código por campanha (POST /g). */
export interface GuardSnippetOptions extends CommonOptions {
  /** slug da campanha */
  camp: string;
}

/** Domain lock de recuperação (modelo antigo, por host, POST /o). */
export interface RecoverySnippetOptions extends CommonOptions {
  /** https://meusite.com.br/lp (sem query nem hash) */
  go: string;
  pct: number;
  /** alocação pausada: o código gerado não redireciona (códigos já instalados continuam como foram gerados) */
  paused?: boolean;
}

export type SnippetOptions = GuardSnippetOptions | RecoverySnippetOptions;

export interface SnippetBuild {
  code: string;
  bytes: number;
  tag: string;
}

const isGuard = (o: SnippetOptions): o is GuardSnippetOptions => 'camp' in o;

function checkEdge(o: CommonOptions): string[] {
  const edge = new URL(o.edge);
  if (edge.protocol !== 'https:' || edge.pathname !== '/' || edge.search || edge.hash || o.edge.endsWith('/')) {
    throw new Error('edge: use https://host sem barra final, caminho ou query');
  }
  if (!Number.isInteger(o.v) || o.v < 1) throw new Error('v: inteiro >= 1');
  if (o.ownHosts.length === 0) throw new Error('ownHosts: vazio');
  return [...new Set(o.ownHosts.map(normalizeHost).map(snippetHash))];
}

function build(o: SnippetOptions, source: string, define: Record<string, string>, own: string[]): SnippetBuild {
  const out = transformSync(source, {
    loader: 'ts',
    minify: true,
    target: 'es2020',
    define: { ...define, EDGE: JSON.stringify(o.edge), V: String(o.v), OWN: JSON.stringify(own.join(',')) },
  });
  const code = out.code.trim();
  const bytes = Buffer.byteLength(code, 'utf8');
  if (bytes > MAX_BYTES) throw new Error(`snippet com ${bytes} bytes; limite ${MAX_BYTES}`);
  return { code, bytes, tag: `<script>${code}</script>` };
}

export function buildSnippet(o: SnippetOptions): SnippetBuild {
  const own = checkEdge(o);
  if (isGuard(o)) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(o.camp)) throw new Error('camp: slug inválido');
    return build(o, LOCK_SOURCE, { CAMP: JSON.stringify(o.camp) }, own);
  }
  const go = new URL(o.go);
  if (go.protocol !== 'https:' || go.search || go.hash) throw new Error('go: https sem query nem hash');
  if (!Number.isInteger(o.pct) || o.pct < 0 || o.pct > 100) throw new Error('pct: inteiro 0-100');
  return build(o, LEGACY_LOCK_SOURCE, { GO: JSON.stringify(o.go), PCT: String(o.pct), PAUSED: o.paused ? '1' : '0' }, own);
}
