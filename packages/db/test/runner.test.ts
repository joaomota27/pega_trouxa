import { describe, expect, it } from 'vitest';
import { loadMigrations, migrate, MigrationError, type Migration } from '../src';
import { emptyDb, MIGRATIONS } from './helpers';

const m = (name: string, sql: string): Migration => ({ name, sql });

describe('runner de migrations', () => {
  it('aplica as dezesseis, é idempotente e registra checksum', async () => {
    const { q } = await emptyDb();
    const all = loadMigrations(MIGRATIONS);
    expect(all).toHaveLength(16);
    expect(await migrate(q, all)).toEqual(all.map((x) => x.name));
    expect(await migrate(q, all)).toEqual([]);
    expect(await q.query('select 1 from schema_migrations')).toHaveLength(16);
  });

  it('migration já aplicada que mudou: drift', async () => {
    const { q } = await emptyDb();
    await migrate(q, [m('001_a.sql', 'create table a (x int)')]);
    await expect(migrate(q, [m('001_a.sql', 'create table a (x int, y int)')])).rejects.toMatchObject({
      code: 'drift',
    });
  });

  it('lacuna: pendente antes de uma aplicada', async () => {
    const { q } = await emptyDb();
    await migrate(q, [m('001_a.sql', 'create table a (x int)'), m('003_c.sql', 'create table c (x int)')]);
    await expect(
      migrate(q, [m('001_a.sql', 'create table a (x int)'), m('002_b.sql', 'create table b (x int)'), m('003_c.sql', 'create table c (x int)')]),
    ).rejects.toMatchObject({ code: 'out_of_order' });
  });

  it('nome fora do padrão é recusado', async () => {
    const { q } = await emptyDb();
    await expect(migrate(q, [m('x.sql', 'select 1')])).rejects.toBeInstanceOf(MigrationError);
  });

  it('migration que falha desfaz tudo da rodada', async () => {
    const { q } = await emptyDb();
    await expect(
      migrate(q, [m('001_a.sql', 'create table a (x int)'), m('002_b.sql', 'create table b (x int); select boom();')]),
    ).rejects.toThrow();
    expect(await q.query(`select 1 from pg_tables where tablename in ('a', 'b')`)).toHaveLength(0);
    expect(await q.query('select 1 from schema_migrations')).toHaveLength(0);
  });
});
