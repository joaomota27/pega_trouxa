import { jsonDiff, type DiffEntry } from './diff';
import { json, type Sql } from './sql';

/** Autor de toda alteração. `id` é nulo só para o sistema (seed, jobs). */
export interface Actor {
  id: string | null;
  label: string;
}

export type AuditAction = 'create' | 'update' | 'delete' | 'publish' | 'reset_buckets';

export interface AuditInput {
  actor: Actor;
  entity: string;
  entityId?: string | null;
  action: AuditAction;
  before: unknown;
  after: unknown;
}

/** Grava a linha de auditoria com o diff. Chamar DENTRO da transação da alteração. */
export async function recordAudit(q: Sql, a: AuditInput): Promise<DiffEntry[]> {
  const diff = jsonDiff(a.before ?? {}, a.after ?? {});
  await q.query(
    `insert into audit_log (actor_id, actor_label, entity, entity_id, action, before, after, diff)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb)`,
    [
      a.actor.id,
      a.actor.label,
      a.entity,
      a.entityId ?? null,
      a.action,
      a.before === undefined ? null : json(a.before),
      a.after === undefined ? null : json(a.after),
      json(diff),
    ],
  );
  return diff;
}

export interface AuditRow {
  /** bigint como texto: o driver pg devolve string, o PGlite number; normalizado no SELECT */
  id: string;
  ts: Date;
  actor_id: string | null;
  actor_label: string;
  entity: string;
  entity_id: string | null;
  action: AuditAction;
  before: unknown;
  after: unknown;
  diff: DiffEntry[];
}

export function listAudit(q: Sql, f: { entity?: string; limit?: number } = {}): Promise<AuditRow[]> {
  const limit = Math.min(Math.max(f.limit ?? 100, 1), 500);
  const cols = 'id::text as id, ts, actor_id, actor_label, entity, entity_id, action, before, after, diff';
  return f.entity
    ? q.query<AuditRow>(`select ${cols} from audit_log where entity = $1 order by audit_log.id desc limit $2`, [f.entity, limit])
    : q.query<AuditRow>(`select ${cols} from audit_log order by audit_log.id desc limit $1`, [limit]);
}
