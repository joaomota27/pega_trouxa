import { AD_LIBRARIES } from './ad-library';
import { TRAFFIC_ORIGINS } from './traffic-origin';

/**
 * Condições de regra: JSON pequeno e fechado, avaliado em JS. Usado no dry-run do painel
 * sobre o decision_log e pelo pipeline (decide). Campos são uma lista branca e SÓ de entrada:
 * o que existe antes da regra rodar. Campos de saída (decision, reason, rule, policy_action,
 * action) seriam circulares. `origin` aqui é a ORIGEM DO TRÁFEGO (meta, google, tiktok, outros), calculada pelos
 * parâmetros da URL; não é o `origin` own/clone do registro.
 * `score` existe porque o pipeline calcula o score ANTES das regras.
 */
export const RULE_FIELDS = ['country', 'asn', 'host', 'path', 'score', 'origin', 'device', 'library'] as const;
/** Tipo de aparelho do visitante, pelo User-Agent e Client Hints (tablet sem "Mobile" no UA conta como desktop). */
export const DEVICES = ['desktop', 'mobile'] as const;
export type Device = (typeof DEVICES)[number];
export type RuleField = (typeof RULE_FIELDS)[number];

export const RULE_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'contains', 'exists', 'missing'] as const;
/** Operadores sem valor. `neq` exige o campo PRESENTE: para "ausente ou diferente" use any[missing, neq]. */
export const VALUELESS_OPS = ['exists', 'missing'] as const;
export type RuleOp = (typeof RULE_OPS)[number];

export type Scalar = string | number;
export type Condition =
  | { field: RuleField; op: 'exists' | 'missing' }
  | { field: RuleField; op: Exclude<RuleOp, 'exists' | 'missing'>; value: Scalar | Scalar[] }
  | { all: Condition[] }
  | { any: Condition[] };

export class ConditionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConditionError';
  }
}

const MAX_GROUP_ITEMS = 20;

/**
 * Operadores válidos por campo. `host` e `path` sempre existem e `score` é sempre calculado: exists e
 * missing não têm sentido neles e são recusados na criação (em vez de virar regra que nunca casa ou
 * que casa sempre). `country` e `asn` podem faltar no request. Texto só em campos de texto, número
 * só em campos numéricos.
 */
export const FIELD_OPS: Readonly<Record<RuleField, readonly RuleOp[]>> = {
  country: ['eq', 'neq', 'in', 'contains', 'exists', 'missing'],
  asn: ['eq', 'neq', 'in', 'gt', 'gte', 'lt', 'lte', 'exists', 'missing'],
  host: ['eq', 'neq', 'in', 'contains'],
  path: ['eq', 'neq', 'in', 'contains'],
  score: ['eq', 'neq', 'in', 'gt', 'gte', 'lt', 'lte'],
  origin: ['eq', 'neq', 'in'],
  device: ['eq', 'neq', 'in'],
  library: ['eq', 'neq', 'in', 'exists', 'missing'],
};
const NUMERIC_FIELDS: ReadonlySet<RuleField> = new Set<RuleField>(['asn', 'score']);

const isObj = (c: unknown): c is Record<string, unknown> => typeof c === 'object' && c !== null && !Array.isArray(c);

function parseLeaf(o: Record<string, unknown>): Condition {
  for (const k of Object.keys(o)) {
    if (k !== 'field' && k !== 'op' && k !== 'value') throw new ConditionError(`chave desconhecida em condição: ${k}`);
  }
  const { field, op, value } = o;
  if (!RULE_FIELDS.includes(field as RuleField)) throw new ConditionError(`campo desconhecido: ${String(field)}`);
  if (!RULE_OPS.includes(op as RuleOp)) throw new ConditionError(`operador desconhecido: ${String(op)}`);
  const f = field as RuleField;
  if (!FIELD_OPS[f].includes(op as RuleOp)) {
    throw new ConditionError(`operador ${String(op)} não vale para o campo ${f} (válidos: ${FIELD_OPS[f].join(', ')})`);
  }
  if (op === 'exists' || op === 'missing') {
    if (value !== undefined) throw new ConditionError(`${op} não leva valor`);
    return { field: f, op };
  }
  const numeric = NUMERIC_FIELDS.has(f);
  const checkOrigin = (v: unknown) => {
    if (f === 'origin' && !(TRAFFIC_ORIGINS as readonly unknown[]).includes(v)) {
      throw new ConditionError(`origin: valores válidos ${TRAFFIC_ORIGINS.join(', ')}`);
    }
  };
  const okScalar = (v: unknown): v is Scalar =>
    numeric ? typeof v === 'number' && Number.isFinite(v) : typeof v === 'string';
  const what = numeric ? 'número' : 'texto';
  if (op === 'in') {
    if (!Array.isArray(value) || value.length === 0 || value.length > 50 || !value.every(okScalar)) {
      throw new ConditionError(`in: lista de 1 a 50 valores, todos ${what} (campo ${f})`);
    }
  } else if (!okScalar(value)) {
    throw new ConditionError(`o campo ${f} compara com ${what}`);
  }
  const checkDevice = (v: unknown) => {
    if (f === 'device' && !(DEVICES as readonly unknown[]).includes(v)) throw new ConditionError(`device: valores válidos ${DEVICES.join(', ')}`);
  };
  for (const v of Array.isArray(value) ? value : [value]) {
    checkOrigin(v);
    checkDevice(v);
    if (f === 'library' && !(AD_LIBRARIES as readonly unknown[]).includes(v)) throw new ConditionError(`library: valores válidos ${AD_LIBRARIES.join(', ')}`);
  }
  return { field: f, op: op as Exclude<RuleOp, 'exists' | 'missing'>, value: value as Scalar | Scalar[] };
}

/**
 * Valida e normaliza uma condição vinda do painel. Lança ConditionError.
 * Uma condição é UMA folha ou UM grupo (`all` e `any`, tratados igual) de 2 a 20 folhas.
 * Grupo dentro de grupo é recusado (um nível só), e objeto que mistura `all`/`any`/campos também.
 */
export function parseCondition(raw: unknown): Condition {
  if (!isObj(raw)) throw new ConditionError('condição deve ser um objeto');
  const hasAll = 'all' in raw;
  const hasAny = 'any' in raw;
  const hasLeaf = 'field' in raw || 'op' in raw || 'value' in raw;
  if (Number(hasAll) + Number(hasAny) + Number(hasLeaf) !== 1) {
    throw new ConditionError('condição mistura all, any e campo/operador/valor: use só um deles');
  }
  if (hasLeaf) return parseLeaf(raw);
  const group = hasAll ? 'all' : 'any';
  if (Object.keys(raw).length !== 1) throw new ConditionError(`${group}: nenhuma outra chave ao lado do grupo`);
  const list = raw[group];
  if (!Array.isArray(list) || list.length < 2) throw new ConditionError(`${group}: pelo menos 2 condições (com uma só, use a condição direta)`);
  if (list.length > MAX_GROUP_ITEMS) throw new ConditionError(`${group}: mais de ${MAX_GROUP_ITEMS} condições`);
  const kids = list.map((k) => {
    if (!isObj(k)) throw new ConditionError('condição deve ser um objeto');
    if ('all' in k || 'any' in k) throw new ConditionError('grupo dentro de grupo: aninhamento além de um nível');
    return parseLeaf(k);
  });
  return group === 'all' ? { all: kids } : { any: kids };
}

export function evalCondition(c: Condition, row: Readonly<Record<string, unknown>>): boolean {
  if ('all' in c) return c.all.every((k) => evalCondition(k, row));
  if ('any' in c) return c.any.some((k) => evalCondition(k, row));
  const v = row[c.field];
  const present = v !== undefined && v !== null && v !== '';
  switch (c.op) {
    case 'exists':
      return present;
    case 'missing':
      return !present;
    case 'eq':
      return v === c.value;
    case 'neq':
      return present && v !== c.value; // campo ausente nunca casa neq
    case 'in':
      return Array.isArray(c.value) && c.value.some((x) => x === v);
    case 'contains':
      return typeof v === 'string' && typeof c.value === 'string' && v.toLowerCase().includes(c.value.toLowerCase());
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof v !== 'number' || typeof c.value !== 'number') return false;
      return c.op === 'gt' ? v > c.value : c.op === 'gte' ? v >= c.value : c.op === 'lt' ? v < c.value : v <= c.value;
    }
  }
}

/** Regra ativa dentro do snapshot de config. Ordem do array = ordem de avaliação. */
export interface Rule {
  id: string;
  name: string;
  condition: Condition;
  action: 'COMPLETA' | 'ENCAMINHAR' | 'REDUZIDA' | 'REDIRECIONAR';
  /** só em REDIRECIONAR: https para onde mandar a visita */
  target?: string;
  /** onde a regra vale: caminho com `/` inicial, sem query; vale nele e abaixo dele. Ausente = site inteiro. */
  scope?: string;
}

export const MAX_SCOPE_LEN = 128;

/** Escopo válido: começa com `/`, sem `?`/`#`, sem espaço, até 128. */
export function isValidScope(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 1 && v.length <= MAX_SCOPE_LEN && v.startsWith('/') && !/[?#\s]/.test(v);
}

/** O caminho cai no escopo? Com fronteira de segmento: `/oferta` cobre `/oferta` e `/oferta/x`, não `/oferta2`. */
export function inScope(scope: string | undefined, path: string): boolean {
  if (scope === undefined) return true;
  const s = scope.length > 1 ? scope.replace(/\/+$/, '') : scope;
  if (s === '/') return true;
  return path === s || path.startsWith(s + '/');
}

/** Primeira regra que casa, ou null. Não lança: condição já foi validada na carga. */
export function firstMatchingRule(rules: readonly Rule[], row: Readonly<Record<string, unknown>>): Rule | null {
  for (const r of rules) if (evalCondition(r.condition, row)) return r;
  return null;
}
