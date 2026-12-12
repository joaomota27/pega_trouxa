import { describe, expect, it } from 'vitest';
import { ConditionError, evalCondition, parseCondition } from '../src';

const row = { country: 'BR', asn: 16509, host: 'clone.io', score: 80, decision: 'ENCAMINHAR', path: '/Oferta/x' };

describe('rule-eval', () => {
  it('operadores', () => {
    const t = (c: unknown) => evalCondition(parseCondition(c), row);
    expect(t({ field: 'country', op: 'eq', value: 'BR' })).toBe(true);
    expect(t({ field: 'country', op: 'neq', value: 'BR' })).toBe(false);
    expect(t({ field: 'score', op: 'gte', value: 80 })).toBe(true);
    expect(t({ field: 'score', op: 'gt', value: 80 })).toBe(false);
    expect(t({ field: 'asn', op: 'in', value: [1, 16509] })).toBe(true);
    expect(t({ field: 'path', op: 'contains', value: 'OFERTA' })).toBe(true);
  });

  it('all e any: um grupo de folhas, tratados igual', () => {
    const leaves = [{ field: 'country', op: 'eq', value: 'BR' }, { field: 'score', op: 'lt', value: 10 }];
    const all = parseCondition({ all: leaves });
    const any = parseCondition({ any: leaves });
    expect(evalCondition(all, { ...row, score: 5 })).toBe(true);
    expect(evalCondition(all, { ...row, score: 50 })).toBe(false); // BR mas score alto
    expect(evalCondition(any, { ...row, score: 50 })).toBe(true); // basta uma
    expect(evalCondition(any, { country: 'US', score: 50 })).toBe(false);
  });

  it('grupo exige 2 a 20 folhas e uma folha avulsa é a condição direta', () => {
    const one = { field: 'country', op: 'eq', value: 'BR' };
    for (const g of ['all', 'any']) {
      expect(() => parseCondition({ [g]: [] })).toThrow(/pelo menos 2/);
      expect(() => parseCondition({ [g]: [one] })).toThrow(/pelo menos 2/);
      expect(() => parseCondition({ [g]: Array.from({ length: 21 }, () => one) })).toThrow(/mais de 20/);
      expect(parseCondition({ [g]: [one, one] })).toBeTruthy();
    }
    expect(parseCondition(one)).toEqual(one);
  });

  it('um nível só: grupo dentro de grupo é recusado, em all e em any', () => {
    const l = { field: 'country', op: 'eq', value: 'BR' };
    for (const [outer, inner] of [['all', 'any'], ['any', 'all'], ['all', 'all'], ['any', 'any']]) {
      expect(() => parseCondition({ [outer!]: [l, { [inner!]: [l, l] }] })).toThrow(/além de um nível/);
    }
  });

  it('mistura inválida: all+any, grupo com campo, folha com chave extra', () => {
    const l = { field: 'country', op: 'eq', value: 'BR' };
    expect(() => parseCondition({ all: [l, l], any: [l, l] })).toThrow(/mistura/);
    expect(() => parseCondition({ all: [l, l], field: 'country', op: 'eq', value: 'BR' })).toThrow(/mistura/);
    expect(() => parseCondition({ all: [l, l], nome: 'x' })).toThrow(/nenhuma outra chave/);
    expect(() => parseCondition({ ...l, extra: 1 })).toThrow(/chave desconhecida/);
    expect(() => parseCondition({ all: [l, 'x'] })).toThrow(/objeto/);
  });

  it('any[missing, neq]: país presente igual, diferente e ausente', () => {
    const c = parseCondition({ any: [{ field: 'country', op: 'missing' }, { field: 'country', op: 'neq', value: 'BR' }] });
    expect(evalCondition(c, { country: 'BR' })).toBe(false); // presente e igual
    expect(evalCondition(c, { country: 'US' })).toBe(true); // presente e diferente
    expect(evalCondition(c, {})).toBe(true); // ausente
    expect(evalCondition(c, { country: null })).toBe(true);
  });

  it('operador por campo: score/host/path sem exists e missing; texto e número nos campos certos', () => {
    for (const f of ['score', 'host', 'path']) {
      for (const op of ['exists', 'missing']) {
        expect(() => parseCondition({ field: f, op }), `${f} ${op}`).toThrow(/não vale para o campo/);
      }
    }
    expect(parseCondition({ field: 'country', op: 'missing' })).toEqual({ field: 'country', op: 'missing' });
    expect(parseCondition({ field: 'asn', op: 'exists' })).toEqual({ field: 'asn', op: 'exists' });
    for (const bad of [
      { field: 'score', op: 'contains', value: '7' }, { field: 'asn', op: 'contains', value: '1' },
      { field: 'host', op: 'gt', value: 1 }, { field: 'country', op: 'lte', value: 1 },
      { field: 'score', op: 'eq', value: '80' }, { field: 'asn', op: 'in', value: ['64500'] },
      { field: 'host', op: 'eq', value: 5 }, { field: 'country', op: 'in', value: [1] },
    ]) expect(() => parseCondition(bad), JSON.stringify(bad)).toThrow(ConditionError);
  });

  it('campo ausente não casa e comparação numérica em texto é falsa', () => {
    expect(evalCondition(parseCondition({ field: 'score', op: 'gt', value: 1 }), { score: 'alto' })).toBe(false);
    expect(evalCondition(parseCondition({ field: 'country', op: 'eq', value: 'BR' }), {})).toBe(false);
  });

  it('rejeita campo fora da lista, operador, tipos e tamanho', () => {
    const bad: unknown[] = [
      null, [], {}, { all: [] }, { field: 'ip', op: 'eq', value: 'x' }, { field: 'country', op: 'regex', value: 'x' },
      { field: 'score', op: 'gt', value: '5' }, { field: 'country', op: 'contains', value: 5 }, { field: 'asn', op: 'in', value: [] },
      { field: 'asn', op: 'eq', value: { a: 1 } },
      { all: Array.from({ length: 21 }, () => ({ field: 'asn', op: 'eq', value: 1 })) },
    ];
    for (const c of bad) expect(() => parseCondition(c), JSON.stringify(c)).toThrow(ConditionError);
  });
});
