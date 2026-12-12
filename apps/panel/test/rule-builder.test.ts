import { describe, expect, it } from 'vitest';
import { buildCondition } from '../src/lib/rule-form';
import { ACTION_LABEL, DEFAULT_ACTION, ENCAMINHAR_WARNING, changeField, changeOp, emptyRow, leafOf, opsFor, sentence, toFormFields, type CondRow } from '../src/lib/rule-builder';

const row = (over: Partial<CondRow>): CondRow => ({ ...emptyRow(), ...over });

describe('ação padrão', () => {
  it('o construtor começa em REDUZIDA e ENCAMINHAR traz o aviso do limite por hora', () => {
    expect(DEFAULT_ACTION).toBe('REDUZIDA');
    expect(Object.keys(ACTION_LABEL)).toContain(DEFAULT_ACTION);
    expect(ENCAMINHAR_WARNING).toMatch(/limite de desvios por hora/);
  });
});

describe('campo caminho', () => {
  it('link inteiro colado vira só o caminho', () => {
    const r = leafOf({ field: 'path', op: 'eq', value: 'https://bomba-proteica.pages.dev/promo?x=1', values: [] });
    expect(r).toEqual({ field: 'path', op: 'eq', value: '/promo' });
    expect(leafOf({ field: 'path', op: 'eq', value: 'https://a.com', values: [] }).value).toBe('/');
    expect(leafOf({ field: 'path', op: 'eq', value: '/oferta', values: [] }).value).toBe('/oferta');
  });
});

describe('escopo na frase', () => {
  it('mostra "só em /oferta e abaixo" quando há escopo, nada quando vazio', () => {
    const rows = [{ field: 'origin' as const, op: 'eq' as const, value: 'meta', values: [] }];
    expect(sentence(rows, 'all', 'COMPLETA', undefined, '', '/oferta')).toContain('(só em /oferta e abaixo)');
    expect(sentence(rows, 'all', 'COMPLETA', undefined, '', '  ')).not.toContain('só em');
  });
});

describe('REDIRECIONAR na frase', () => {
  it('mostra o destino digitado, ou reticências enquanto vazio', () => {
    const rows = [{ field: 'origin' as const, op: 'eq' as const, value: 'meta', values: [] }];
    expect(sentence(rows, 'all', 'REDIRECIONAR', undefined, 'https://a.com/x')).toContain('redirecionar para https://a.com/x');
    expect(sentence(rows, 'all', 'REDIRECIONAR')).toContain('redirecionar para …');
  });
});

describe('construtor de regras: do clique ao que o servidor aceita', () => {
  it('uma condição simples vira field/op/value (sem JSON)', () => {
    const f = toFormFields([row({ field: 'country', op: 'eq', value: 'BR' })], 'all');
    expect(f).toEqual({ field: 'country', op: 'eq', value: 'BR', advanced: '' });
    expect(buildCondition(f)).toEqual({ field: 'country', op: 'eq', value: 'BR' });
  });

  it('"for um destes" junta os escolhidos e o servidor lê como lista (numérica em ASN)', () => {
    const f = toFormFields([row({ field: 'asn', op: 'in', values: ['32934', '15169'] })], 'all');
    expect(buildCondition(f)).toEqual({ field: 'asn', op: 'in', value: [32934, 15169] });
  });

  it('várias condições viram all/any em JSON, com número como número', () => {
    const rows = [row({ field: 'score', op: 'gte', value: '70' }), row({ field: 'country', op: 'neq', value: 'BR' })];
    expect(JSON.parse(toFormFields(rows, 'all').advanced)).toEqual({ all: [{ field: 'score', op: 'gte', value: 70 }, { field: 'country', op: 'neq', value: 'BR' }] });
    expect(Object.keys(JSON.parse(toFormFields(rows, 'any').advanced))).toEqual(['any']);
    expect(() => buildCondition(toFormFields(rows, 'all'))).not.toThrow();
  });

  it('existe/ausente não levam valor', () => {
    const f = toFormFields([row({ field: 'country', op: 'missing' })], 'all');
    expect(f.value).toBe('');
    expect(buildCondition(f)).toEqual({ field: 'country', op: 'missing' });
  });

  it('valor faltando: erro em português, nada de enviar', () => {
    expect(() => toFormFields([row({ field: 'host', op: 'eq' })], 'all')).toThrow(/informe o valor/);
    expect(() => toFormFields([row({ field: 'country', op: 'in', values: [] })], 'all')).toThrow(/ao menos um valor/);
    expect(() => toFormFields([row({ field: 'score', op: 'gte', value: 'abc' })], 'all')).toThrow(/não é número/);
    expect(() => toFormFields([], 'all')).toThrow(/ao menos uma condição/);
  });

  it('cada campo só oferece os operadores que o edge aceita', () => {
    expect(opsFor('origin')).toEqual(['eq', 'neq', 'in']);
    expect(opsFor('score')).not.toContain('contains');
    expect(opsFor('country')).not.toContain('gt');
  });

  it('trocar de campo descarta valor que não vale e operador inválido', () => {
    const r = changeField(row({ field: 'score', op: 'gte', value: '70' }), 'origin');
    expect(r).toMatchObject({ field: 'origin', op: 'eq', value: '', values: [] });
    expect(changeField(row({ field: 'country', op: 'eq', value: 'BR' }), 'host').op).toBe('eq');
  });

  it('entrar e sair de "um destes" preserva a escolha', () => {
    const a = changeOp(row({ field: 'country', op: 'eq', value: 'BR' }), 'in');
    expect(a).toMatchObject({ op: 'in', values: ['BR'], value: '' });
    expect(changeOp(a, 'eq')).toMatchObject({ op: 'eq', value: 'BR', values: [] });
  });

  it('a frase lê como português e mostra nomes, não códigos', () => {
    const rows = [row({ field: 'score', op: 'gte', value: '70' }), row({ field: 'origin', op: 'in', values: ['meta', 'tiktok'] })];
    const s = sentence(rows, 'all', 'REDUZIDA');
    expect(s).toBe('Quando chance de ser robô (score 0 a 100) for pelo menos 70 E de onde veio o tráfego for um destes Meta (Facebook e Instagram) ou TikTok: mostrar a versão reduzida da página.');
    expect(sentence([row({ field: 'asn', op: 'eq', value: '32934' })], 'any', 'COMPLETA')).toContain('Meta (Facebook)');
    expect(Object.keys(ACTION_LABEL)).toEqual(['COMPLETA', 'ENCAMINHAR', 'REDUZIDA', 'REDIRECIONAR']);
  });
});
