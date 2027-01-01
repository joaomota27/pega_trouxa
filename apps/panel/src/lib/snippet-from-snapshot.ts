import type { DesvioConfig } from '@desvio/core';
import { buildSnippet } from '@desvio/snippet/src/build';

export type SnippetView =
  | { ok: true; tag: string; bytes: number; version: number; pct: number; paused: boolean; configVersion: string }
  | { ok: false; error: string };

export type GuardSnippetView = { ok: true; tag: string; bytes: number; version: number } | { ok: false; error: string };

/**
 * O código das cópias nasce do snapshot PUBLICADO (o que o edge realmente usa), nunca do rascunho em `settings`.
 * Sem publicação não há código. Porcentagem fracionária (dado antigo) é arredondada: nunca derruba a caixa.
 */
export function snippetFromSnapshot(snap: DesvioConfig | null, edge: string | undefined): SnippetView {
  if (!snap) return { ok: false, error: 'Ainda não há versão publicada. Faça o passo 1 e o 2 e clique em Publicar: o código é gerado a partir do que está no ar.' };
  if (!edge) return { ok: false, error: 'Falta uma configuração do servidor (EDGE_URL). Peça a quem instalou o sistema para preencher.' };
  try {
    const go = new URL(snap.recoveryUrl);
    go.search = '';
    go.hash = '';
    const pct = Math.min(100, Math.max(0, Math.round(snap.allocation.globalPct)));
    const paused = snap.allocation.paused === true;
    const b = buildSnippet({ edge: edge.replace(/\/$/, ''), go: go.toString(), pct, paused, v: snap.snippetCurrentVersion, ownHosts: [...snap.ownHosts, ...(snap.safeHosts ?? [])] });
    return { ok: true, tag: b.tag, bytes: b.bytes, version: snap.snippetCurrentVersion, pct, paused, configVersion: snap.version };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Código do guard de clone de UMA campanha (POST /g). Vai na página de oferta; só age quando ela
 * abre num endereço que não é seu. Não depende do snapshot global estar publicado.
 */
export function guardSnippet(edge: string | undefined, camp: string, version: number, ownHosts: readonly string[]): GuardSnippetView {
  if (!edge) return { ok: false, error: 'Falta uma configuração do servidor (EDGE_URL). Peça a quem instalou o sistema para preencher.' };
  try {
    const b = buildSnippet({ edge: edge.replace(/\/$/, ''), camp, v: version, ownHosts: [...ownHosts] });
    return { ok: true, tag: b.tag, bytes: b.bytes, version };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
