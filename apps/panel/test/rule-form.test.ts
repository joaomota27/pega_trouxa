import { describe, expect, it } from 'vitest';
import { buildCondition, RULE_FIELDS, RULE_OPS } from '../src/lib/rule-form';

describe('formulário de regra', () => {
  it('lista de campos só de entrada; exists e missing disponíveis', () => {
    expect([...RULE_FIELDS]).toEqual(['country', 'asn', 'host', 'path', 'score', 'origin', 'device', 'library']);
    expect(RULE_OPS).toContain('exists');
    expect(RULE_OPS).toContain('missing');
  });
  it('exists/missing não exigem valor', () => {
    expect(buildCondition({ field: 'country', op: 'missing', value: '', advanced: '' })).toEqual({ field: 'country', op: 'missing' });
    expect(buildCondition({ field: 'country', op: 'exists', value: '', advanced: '' })).toEqual({ field: 'country', op: 'exists' });
  });
  it('campo de saída é recusado, no formulário simples e no JSON avançado', () => {
    expect(() => buildCondition({ field: 'decision', op: 'eq', value: 'x', advanced: '' })).toThrow(/campo desconhecido/);
    expect(() => buildCondition({ field: 'country', op: 'eq', value: 'x', advanced: '{"field":"action","op":"eq","value":"served"}' })).toThrow(/campo desconhecido/);
  });
  it('demais operadores continuam pedindo valor', () => {
    expect(() => buildCondition({ field: 'country', op: 'eq', value: '', advanced: '' })).toThrow(/informe o valor/);
  });
});
