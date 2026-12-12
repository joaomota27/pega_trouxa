import { classifyAdLibrary, classifyOrigin, deviceFromHeaders, evalCondition, parseCondition } from '@desvio/core';
import { recordAudit, type Actor } from './audit';
import { json, type Sql } from './sql';

export interface RuleRow {
  id: string;
  position: number;
  name: string;
  condition: unknown;
  action: 'COMPLETA' | 'ENCAMINHAR' | 'REDUZIDA';
  status: 'draft' | 'dry_run' | 'active';
  dry_run_at: Date | null;
  dry_run_matched: number | null;
}

export class RuleError extends Error {
  constructor(
    readonly code: 'dry_run_required' | 'not_found' | 'bad_order',
    message: string,
  ) {
    super(message);
    this.name = 'RuleError';
  }
}

export const listRules = (q: Sql): Promise<RuleRow[]> => q.query<RuleRow>('select * from rules order by position');

export async function createRule(
  q: Sql,
  actor: Actor,
  r: { name: string; condition: unknown; action: RuleRow['action'] },
): Promise<RuleRow> {
  const condition = parseCondition(r.condition);
  return q.tx(async (t) => {
    const [row] = await t.query<RuleRow>(
      `insert into rules (position, name, condition, action)
       values ((select coalesce(max(position), 0) + 1 from rules), $1, $2::jsonb, $3) returning *`,
      [r.name, json(condition), r.action],
    );
    if (!row) throw new Error('insert sem retorno');
    await recordAudit(t, { actor, entity: 'rule', entityId: row.id, action: 'create', before: null, after: { name: r.name, condition, action: r.action, status: 'draft' } });
    return row;
  });
}

/** Resultado do dry-run, calculado por quem o executou. Marca a regra como `dry_run`. */
export function recordDryRun(q: Sql, actor: Actor, id: string, matched: number): Promise<void> {
  return q.tx(async (t) => {
    const [cur] = await t.query<RuleRow>('select * from rules where id = $1', [id]);
    if (!cur) throw new RuleError('not_found', id);
    await t.query(`update rules set status = 'dry_run', dry_run_at = now(), dry_run_matched = $2, updated_at = now() where id = $1`, [id, matched]);
    await recordAudit(t, { actor, entity: 'rule', entityId: id, action: 'update', before: { status: cur.status, dryRunMatched: cur.dry_run_matched }, after: { status: 'dry_run', dryRunMatched: matched } });
  });
}

/** Ativa só com dry-run registrado (a constraint do banco é a segunda barreira). */
export function activateRule(q: Sql, actor: Actor, id: string): Promise<void> {
  return q.tx(async (t) => {
    const [cur] = await t.query<RuleRow>('select * from rules where id = $1', [id]);
    if (!cur) throw new RuleError('not_found', id);
    if (cur.dry_run_at === null) throw new RuleError('dry_run_required', `regra ${id} sem dry-run`);
    if (cur.status === 'active') return;
    await t.query(`update rules set status = 'active', updated_at = now() where id = $1`, [id]);
    await recordAudit(t, { actor, entity: 'rule', entityId: id, action: 'update', before: { status: cur.status }, after: { status: 'active' } });
  });
}

/** Editar condição ou ação invalida o dry-run: volta a rascunho. */
export async function updateRule(
  q: Sql,
  actor: Actor,
  id: string,
  patch: { name?: string; condition?: unknown; action?: RuleRow['action'] },
): Promise<void> {
  const validated = patch.condition === undefined ? undefined : parseCondition(patch.condition);
  return q.tx(async (t) => {
    const [cur] = await t.query<RuleRow>('select * from rules where id = $1', [id]);
    if (!cur) throw new RuleError('not_found', id);
    const next = { name: patch.name ?? cur.name, condition: validated ?? cur.condition, action: patch.action ?? cur.action };
    await t.query(
      `update rules set name = $2, condition = $3::jsonb, action = $4, status = 'draft', dry_run_at = null, dry_run_matched = null, updated_at = now() where id = $1`,
      [id, next.name, json(next.condition), next.action],
    );
    await recordAudit(t, { actor, entity: 'rule', entityId: id, action: 'update', before: { name: cur.name, condition: cur.condition, action: cur.action, status: cur.status }, after: { ...next, status: 'draft' } });
  });
}

/** Nova ordem = lista completa dos ids. Posições trocam na mesma transação (unique deferrable). */
export function reorderRules(q: Sql, actor: Actor, ids: readonly string[]): Promise<void> {
  return q.tx(async (t) => {
    const cur = await t.query<{ id: string; position: number }>('select id, position from rules order by position');
    if (ids.length !== cur.length || new Set(ids).size !== ids.length || !cur.every((r) => ids.includes(r.id))) {
      throw new RuleError('bad_order', 'a lista precisa conter todas as regras, uma vez cada');
    }
    for (const [i, id] of ids.entries()) await t.query('update rules set position = $2 where id = $1', [id, i + 1]);
    await recordAudit(t, { actor, entity: 'rule', action: 'update', before: { order: cur.map((r) => r.id) }, after: { order: [...ids] } });
  });
}

/** headers guardados no input do log (jsonb): só strings valem. Sem UA vira desktop, como no pipeline. */
function deviceOfRow(h: unknown): 'desktop' | 'mobile' {
  const o = typeof h === 'string' ? (JSON.parse(h) as unknown) : h;
  const headers: Record<string, string> = {};
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (typeof v === 'string') headers[k.toLowerCase()] = v;
  return deviceFromHeaders(headers);
}

export interface DryRunResult {
  matched: number;
  total: number;
  windowHours: number;
}

// `origin` (do tráfego) não é coluna: sai do `search` guardado no record, com a mesma função do pipeline
const DRY_RUN_COLUMNS = `country, asn, host, path, score, record->>'search' as search, input->'headers' as headers, input->'headers'->>'referer' as referer`;

/**
 * Dry-run de verdade: avalia a condição sobre as decisões reais das últimas `hours` horas
 * (até 20 mil linhas) e registra o resultado. A regra passa a `dry_run` e pode ser ativada.
 */
export async function dryRunRule(q: Sql, actor: Actor, id: string, hours = 24): Promise<DryRunResult> {
  const [rule] = await q.query<RuleRow>('select * from rules where id = $1', [id]);
  if (!rule) throw new RuleError('not_found', id);
  const cond = parseCondition(rule.condition);
  const rows = await q.query<Record<string, unknown>>(
    `select ${DRY_RUN_COLUMNS} from decision_log where ts >= now() - make_interval(hours => $1) order by ts desc limit 20000`,
    [hours],
  );
  const matched = rows.filter((r) => evalCondition(cond, { ...r, origin: classifyOrigin(typeof r['search'] === 'string' ? r['search'] : ''), device: deviceOfRow(r['headers']), library: classifyAdLibrary(typeof r['referer'] === 'string' ? r['referer'] : undefined, typeof r['search'] === 'string' ? r['search'] : '') })).length;
  await recordDryRun(q, actor, id, matched);
  return { matched, total: rows.length, windowHours: hours };
}

/** Remove a regra e fecha o vão nas posições. Auditado com o conteúdo apagado. */
export async function deleteRule(q: Sql, actor: Actor, id: string): Promise<void> {
  return q.tx(async (t) => {
    const [cur] = await t.query<RuleRow>('select * from rules where id = $1', [id]);
    if (!cur) throw new RuleError('not_found', id);
    await t.query('delete from rules where id = $1', [id]);
    await t.query('update rules set position = position - 1 where position > $1', [cur.position]);
    await recordAudit(t, { actor, entity: 'rule', entityId: id, action: 'delete', before: { name: cur.name, condition: cur.condition, action: cur.action, status: cur.status }, after: null });
  });
}
