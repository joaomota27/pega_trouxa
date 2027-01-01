import { defaultConfig, type DesvioConfig } from '@desvio/core';
import { describe, expect, it } from 'vitest';
import { guardSnippet, snippetFromSnapshot } from '../src/lib/snippet-from-snapshot';

const snap = (over: Partial<DesvioConfig> = {}, alloc: Partial<DesvioConfig['allocation']> = {}): DesvioConfig =>
  defaultConfig({
    version: 'v-pub',
    ownHosts: ['meusite.com.br'],
    recoveryUrl: 'https://meusite.com.br/lp?x=1#y',
    snippetCurrentVersion: 4,
    allocation: { paused: false, globalPct: 20, epoch: 1, hourlyCap: 1000, ttlSec: 86400, ...alloc },
    ...over,
  });
const EDGE = 'https://edge.exemplo.com/';

describe('código das cópias a partir do snapshot publicado', () => {
  it('sem publicação: sem código e com aviso (nunca gera do rascunho)', () => {
    const v = snippetFromSnapshot(null, EDGE);
    expect(v).toMatchObject({ ok: false });
    expect((v as { error: string }).error).toMatch(/Publicar/);
  });

  it('usa o que está publicado: pct, versão, domínios e a recuperação sem query', () => {
    const v = snippetFromSnapshot(snap(), EDGE);
    expect(v).toMatchObject({ ok: true, pct: 20, version: 4, paused: false, configVersion: 'v-pub' });
    if (v.ok) {
      expect(v.tag.startsWith('<script>')).toBe(true);
      expect(v.tag).toContain('https://meusite.com.br/lp');
      expect(v.tag).not.toContain('x=1');
    }
  });

  it('porcentagem fracionária antiga (12,5) arredonda em vez de derrubar a caixa', () => {
    const v = snippetFromSnapshot(snap({}, { globalPct: 12.5 }), EDGE);
    expect(v).toMatchObject({ ok: true, pct: 13 });
  });

  it('pausado: marca paused e o código gerado é diferente do ativo', () => {
    const on = snippetFromSnapshot(snap({}, { paused: true }), EDGE);
    const off = snippetFromSnapshot(snap(), EDGE);
    expect(on).toMatchObject({ ok: true, paused: true });
    expect(on.ok && off.ok && on.tag !== off.tag).toBe(true);
  });

  it('o código também ignora hosts safe (não redireciona nem avisa lá), sem pô-los em ownHosts', () => {
    const a = snippetFromSnapshot(snap({ safeHosts: ['seguro.example'] }), EDGE);
    const b = snippetFromSnapshot(snap(), EDGE);
    expect(a.ok && b.ok && a.tag !== b.tag).toBe(true);
  });

  it('sem EDGE_URL: erro claro, não exceção', () => {
    expect(snippetFromSnapshot(snap(), undefined)).toMatchObject({ ok: false });
  });
});

describe('código do guard de clone por campanha', () => {
  it('aponta para /g, leva o apelido da campanha e os domínios próprios', () => {
    const v = guardSnippet(EDGE, 'oferta-x', 2, ['meusite.com.br']);
    expect(v).toMatchObject({ ok: true, version: 2 });
    if (v.ok) {
      expect(v.tag.startsWith('<script>')).toBe(true);
      expect(v.tag).toContain('https://edge.exemplo.com');
      expect(v.tag).toContain('/g');
      expect(v.tag).toContain('oferta-x');
      expect(v.tag).not.toContain('/o');
      expect(v.bytes).toBeLessThanOrEqual(1250);
    }
  });

  it('sem EDGE_URL ou apelido inválido: erro claro, não exceção', () => {
    expect(guardSnippet(undefined, 'oferta-x', 1, ['meusite.com.br'])).toMatchObject({ ok: false });
    expect(guardSnippet(EDGE, 'Slug Ruim', 1, ['meusite.com.br'])).toMatchObject({ ok: false });
  });
});
