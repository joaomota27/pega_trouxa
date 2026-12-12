import { ConditionError, parseCondition, RULE_FIELDS, RULE_OPS, type Condition } from '@desvio/core';

export { RULE_FIELDS, RULE_OPS };

const NUMERIC_FIELDS = new Set(['asn', 'score']);

/**
 * Monta a condição do formulário simples (campo, operador, valor) ou, se vier JSON no
 * campo avançado, usa o JSON. Sempre passa por parseCondition.
 */
export function buildCondition(f: { field: string; op: string; value: string; advanced: string }): Condition {
  if (f.advanced) {
    let raw: unknown;
    try {
      raw = JSON.parse(f.advanced);
    } catch {
      throw new ConditionError('JSON avançado inválido');
    }
    return parseCondition(raw);
  }
  const scalar = (v: string): string | number => {
    if (NUMERIC_FIELDS.has(f.field) || ['gt', 'gte', 'lt', 'lte'].includes(f.op)) {
      const n = Number(v.replace(',', '.'));
      if (!Number.isFinite(n)) throw new ConditionError(`"${v}" não é número`);
      return n;
    }
    return v;
  };
  if (f.op === 'exists' || f.op === 'missing') return parseCondition({ field: f.field, op: f.op });
  if (f.value === '') throw new ConditionError('informe o valor');
  const value = f.op === 'in' ? f.value.split(',').map((x) => scalar(x.trim())) : scalar(f.value);
  return parseCondition({ field: f.field, op: f.op, value });
}
