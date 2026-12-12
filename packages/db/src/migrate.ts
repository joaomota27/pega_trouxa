import { readdirSync, readFileSync } from 'node:fs';
import { cyrb53 } from '@desvio/core';
import type { Sql } from './sql';

export interface Migration {
  name: string;
  sql: string;
}

export class MigrationError extends Error {
  constructor(
    readonly code: 'drift' | 'out_of_order' | 'bad_name',
    message: string,
  ) {
    super(message);
    this.name = 'MigrationError';
  }
}

export const checksum = (sql: string): string => cyrb53(sql).toString(36) + cyrb53(sql, 3).toString(36);

/** Lê `NNN_nome.sql` de uma pasta, em ordem. */
export function loadMigrations(dir: URL): Migration[] {
  return readdirSync(dir)
    .filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((name) => ({ name, sql: readFileSync(new URL(name, dir), 'utf8') }));
}

/**
 * Aplica as migrations pendentes numa transação, sob advisory lock (um runner por vez).
 * Migration já aplicada não pode mudar (checksum) e não pode haver lacuna: uma pendente
 * antes de uma aplicada indica ordem quebrada. Devolve os nomes aplicados agora.
 */
export async function migrate(q: Sql, migrations: readonly Migration[]): Promise<string[]> {
  await q.exec(`create table if not exists schema_migrations (
    name text primary key, checksum text not null, applied_at timestamptz not null default now())`);
  const sorted = [...migrations].sort((a, b) => a.name.localeCompare(b.name));
  for (const m of sorted) {
    if (!/^\d{3}_[a-z0-9_]+\.sql$/.test(m.name)) throw new MigrationError('bad_name', m.name);
  }
  return q.tx(async (t) => {
    await t.query('select pg_advisory_xact_lock(727274)');
    const done = new Map(
      (await t.query<{ name: string; checksum: string }>('select name, checksum from schema_migrations')).map(
        (r) => [r.name, r.checksum] as const,
      ),
    );
    const applied: string[] = [];
    let pendingSeen: string | null = null;
    for (const m of sorted) {
      const sum = checksum(m.sql);
      const prev = done.get(m.name);
      if (prev !== undefined) {
        if (prev !== sum) throw new MigrationError('drift', `${m.name} mudou depois de aplicada`);
        if (pendingSeen) throw new MigrationError('out_of_order', `${pendingSeen} pendente antes de ${m.name} aplicada`);
        continue;
      }
      pendingSeen ??= m.name;
      await t.exec(m.sql);
      await t.query('insert into schema_migrations (name, checksum) values ($1, $2)', [m.name, sum]);
      applied.push(m.name);
    }
    return applied;
  });
}
