import { describe, expect, it } from 'vitest';
import { jsonDiff } from '../src';

describe('jsonDiff', () => {
  it('igual = vazio, mesmo com chaves em ordem diferente', () => {
    expect(jsonDiff({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toEqual([]);
  });
  it('desce em objetos: change, add e remove com caminho', () => {
    expect(jsonDiff({ a: { x: 1, y: 2 }, k: 1 }, { a: { x: 5, z: 3 }, n: 1 })).toEqual([
      { path: 'a.x', op: 'change', before: 1, after: 5 },
      { path: 'a.y', op: 'remove', before: 2 },
      { path: 'a.z', op: 'add', after: 3 },
      { path: 'k', op: 'remove', before: 1 },
      { path: 'n', op: 'add', after: 1 },
    ]);
  });
  it('array é folha', () => {
    expect(jsonDiff({ ips: ['1.1.1.1'] }, { ips: ['1.1.1.1', '2.2.2.2'] })).toEqual([
      { path: 'ips', op: 'change', before: ['1.1.1.1'], after: ['1.1.1.1', '2.2.2.2'] },
    ]);
  });
  it('raiz escalar', () => {
    expect(jsonDiff(1, 2)).toEqual([{ path: '$', op: 'change', before: 1, after: 2 }]);
  });
});
