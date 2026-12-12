import { FIELD_OPS, TRAFFIC_ORIGINS, type RuleField, type RuleOp } from '@desvio/core';

/** Estado de uma linha do construtor: o que o usuário escolhe, sem digitar JSON. */
export interface CondRow {
  field: RuleField;
  op: RuleOp;
  /** valor único (eq, neq, contains, gt…) */
  value: string;
  /** valores de "for um destes" (in) */
  values: string[];
}

export type Join = 'all' | 'any';

export const FIELD_LABEL: Record<RuleField, string> = {
  country: 'País do visitante',
  asn: 'Rede (ASN) do visitante',
  host: 'Domínio acessado',
  path: 'Endereço da página (caminho)',
  score: 'Chance de ser robô (score 0 a 100)',
  origin: 'De onde veio o tráfego',
  device: 'Aparelho do visitante',
  library: 'Veio de biblioteca de anúncios',
};

export const OP_LABEL: Record<RuleOp, string> = {
  eq: 'for igual a',
  neq: 'for diferente de',
  in: 'for um destes',
  contains: 'contiver',
  gt: 'for maior que',
  gte: 'for pelo menos',
  lt: 'for menor que',
  lte: 'for no máximo',
  exists: 'for conhecido',
  missing: 'não for identificado',
};

/** Operadores que o campo aceita, na ordem em que aparecem (a mesma validação do edge). */
export const opsFor = (field: RuleField): readonly RuleOp[] => FIELD_OPS[field];

export const ORIGIN_LABEL: Record<string, string> = { meta: 'Meta (Facebook e Instagram)', google: 'Google', tiktok: 'TikTok', outros: 'Outros' };
export const DEVICE_LABEL: Record<string, string> = { desktop: 'Computador (desktop)', mobile: 'Celular (mobile)' };
export const LIBRARY_LABEL: Record<string, string> = { meta: 'Biblioteca de anúncios do Facebook/Meta', google: 'Central de transparência de anúncios do Google', tiktok: 'Biblioteca de anúncios do TikTok' };
export const LIBRARY_VALUES: readonly string[] = ['meta', 'google', 'tiktok'];
export const DEVICE_VALUES: readonly string[] = ['desktop', 'mobile'];
export const ORIGIN_VALUES: readonly string[] = TRAFFIC_ORIGINS;

/** Redes conhecidas: atalho para não decorar número de ASN. */
export const KNOWN_ASNS: readonly { asn: number; label: string }[] = [
  { asn: 32934, label: 'Meta (Facebook)' },
  { asn: 15169, label: 'Google' },
  { asn: 396982, label: 'Google Cloud' },
  { asn: 16509, label: 'Amazon AWS' },
  { asn: 14618, label: 'Amazon AWS (2)' },
  { asn: 8075, label: 'Microsoft Azure' },
  { asn: 14061, label: 'DigitalOcean' },
  { asn: 16276, label: 'OVH' },
  { asn: 24940, label: 'Hetzner' },
];

export const SCORE_PRESETS: readonly { value: number; label: string }[] = [
  { value: 90, label: '90 · quase certeza de robô' },
  { value: 70, label: '70 · provável robô (limite do rate limit)' },
  { value: 40, label: '40 · suspeito' },
];

export const ACTION_LABEL = {
  COMPLETA: 'Mostrar a página completa',
  ENCAMINHAR: 'Encaminhar para a página de recuperação',
  REDUZIDA: 'Mostrar a versão reduzida da página',
  REDIRECIONAR: 'Redirecionar para outro endereço',
} as const;
export type ActionName = keyof typeof ACTION_LABEL;

/** Ação pré-selecionada ao criar uma regra. */
export const DEFAULT_ACTION: ActionName = 'REDUZIDA';

/** Aviso mostrado ao escolher ENCAMINHAR: ele divide o limite por hora com o desvio automático. */
export const ENCAMINHAR_WARNING = 'Atenção: ENCAMINHAR divide o limite de desvios por hora com o desvio automático de “Quanto desviar”. Muitas regras desse tipo esgotam o limite mais cedo e o resto passa a ver a página completa.';

const NUMERIC: ReadonlySet<RuleField> = new Set<RuleField>(['asn', 'score']);
const VALUELESS: ReadonlySet<RuleOp> = new Set<RuleOp>(['exists', 'missing']);

export const emptyRow = (field: RuleField = 'country'): CondRow => ({ field, op: opsFor(field)[0]!, value: '', values: [] });

/** Troca o campo e mantém o operador só se ele ainda valer; limpa os valores (não valem em outro campo). */
export function changeField(row: CondRow, field: RuleField): CondRow {
  const ops = opsFor(field);
  return { field, op: ops.includes(row.op) ? row.op : ops[0]!, value: '', values: [] };
}

/** Troca o operador; sai de/entra em "um destes" sem perder o que já foi escolhido. */
export function changeOp(row: CondRow, op: RuleOp): CondRow {
  if (op === 'in' && row.op !== 'in') return { ...row, op, values: row.value ? [row.value] : [], value: '' };
  if (row.op === 'in' && op !== 'in') return { ...row, op, value: row.values[0] ?? '', values: [] };
  return { ...row, op };
}

/** Quem cola o link inteiro no campo "caminho": vira só o caminho (/promo). O caminho nunca inclui domínio nem ?parâmetros. */
const asPath = (v: string): string => {
  const t = v.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return t;
  try {
    return new URL(t).pathname || '/';
  } catch {
    return t;
  }
};

const scalar = (field: RuleField, v: string): string | number => {
  if (field === 'path') return asPath(v);
  if (!NUMERIC.has(field)) return v;
  const n = Number(v.replace(',', '.'));
  if (v.trim() === '' || !Number.isFinite(n)) throw new Error(`"${v}" não é número`);
  return n;
};

/** Uma linha → a folha de condição que o edge entende. Lança com mensagem em português se faltar valor. */
export function leafOf(r: CondRow): { field: string; op: string; value?: string | number | (string | number)[] } {
  if (VALUELESS.has(r.op)) return { field: r.field, op: r.op };
  if (r.op === 'in') {
    const list = r.values.map((v) => v.trim()).filter(Boolean);
    if (list.length === 0) throw new Error(`escolha ao menos um valor para "${FIELD_LABEL[r.field]}"`);
    return { field: r.field, op: r.op, value: list.map((v) => scalar(r.field, v)) };
  }
  if (r.value.trim() === '') throw new Error(`informe o valor de "${FIELD_LABEL[r.field]}"`);
  return { field: r.field, op: r.op, value: scalar(r.field, r.value.trim()) };
}

/**
 * Linhas → campos do formulário que a action já entende (field/op/value para uma condição;
 * `advanced` com o JSON para várias). O servidor valida tudo de novo com o mesmo parseCondition.
 */
export function toFormFields(rows: readonly CondRow[], join: Join): { field: string; op: string; value: string; advanced: string } {
  if (rows.length === 0) throw new Error('adicione ao menos uma condição');
  if (rows.length === 1) {
    const r = rows[0]!;
    const leaf = leafOf(r);
    const value = leaf.value === undefined ? '' : Array.isArray(leaf.value) ? leaf.value.join(',') : String(leaf.value);
    return { field: r.field, op: r.op, value, advanced: '' };
  }
  return { field: '', op: '', value: '', advanced: JSON.stringify({ [join]: rows.map(leafOf) }) };
}

const q = (s: string) => `“${s}”`;

/** Frase em português: o que a regra faz, para o usuário conferir antes de salvar. */
export function sentence(rows: readonly CondRow[], join: Join, action: ActionName, labelOf?: (field: RuleField, v: string) => string | undefined, target = '', scope = ''): string {
  const part = (r: CondRow): string => {
    const subject = FIELD_LABEL[r.field].toLowerCase();
    if (r.field === 'library' && VALUELESS.has(r.op)) return r.op === 'exists' ? 'o visitante vier de uma biblioteca de anúncios' : 'o visitante não vier de biblioteca de anúncios';
    if (VALUELESS.has(r.op)) return `${subject} ${OP_LABEL[r.op]}`;
    const show = (v: string): string => {
      const custom = labelOf?.(r.field, v);
      if (custom) return custom;
      if (r.field === 'origin') return ORIGIN_LABEL[v] ?? v;
      if (r.field === 'device') return DEVICE_LABEL[v] ?? v;
      if (r.field === 'library') return LIBRARY_LABEL[v] ?? v;
      if (r.field === 'asn') return KNOWN_ASNS.find((a) => String(a.asn) === v)?.label ?? `AS${v}`;
      return r.field === 'path' ? q(v) : v;
    };
    const vals = r.op === 'in' ? r.values.map(show).join(' ou ') : r.value ? show(r.value) : '…';
    return `${subject} ${OP_LABEL[r.op]} ${vals || '…'}`;
  };
  const glue = join === 'all' ? ' E ' : ' OU ';
  const what = action === 'REDIRECIONAR' ? `redirecionar para ${target.trim() || '…'}` : ACTION_LABEL[action].toLowerCase();
  const where = scope.trim() ? ` (só em ${scope.trim()} e abaixo)` : '';
  return `Quando ${rows.map(part).join(glue)}${where}: ${what}.`;
}
