import { readdirSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeDb, type Raw } from './helpers';

const DIR = new URL('../migrations/', import.meta.url);

const fresh = async (): Promise<Raw> => (await makeDb()).raw;

const DEC = `insert into decision_log (ts, request_id, host, path, fp, score, decision, reason, rule, origin, action, status,
  policy_action, rcid, location, input_hash, config_version, input, record)`;
const decRow = (id: string, over: { decision?: string; rcid?: string | null; ts?: string; host?: string } = {}) => {
  const decision = over.decision ?? 'COMPLETA';
  const rcid = over.rcid === undefined ? (decision === 'ENCAMINHAR' ? `'rc_${id}'` : 'null') : over.rcid === null ? 'null' : `'${over.rcid}'`;
  return `${DEC} values ('${over.ts ?? '2026-12-06T12:00:00Z'}', '${id}', '${over.host ?? 'clone.example'}', '/', 'fp1', 10,
    '${decision}', 'first_hit', 'alloc:first_hit', 'clone', 'served', 200, 'allow', ${rcid}, ${decision === 'ENCAMINHAR' ? "'https://meusite.com.br/lp'" : 'null'}, 'h', 'v1', '{}', '{}')`;
};
const BEA = `insert into beacon_log (ts, request_id, fp, ok, reason, v, stale, host, rc, config_version)`;
const beaRow = (id: string, o: { ok?: boolean; reason?: string | null; stale?: boolean; host?: string | null; rc?: string | null; ts?: string } = {}) => {
  const q = (v: string | null | undefined) => (v === null || v === undefined ? 'null' : `'${v}'`);
  return `${BEA} values ('${o.ts ?? '2026-12-06T12:00:00Z'}', '${id}', 'fp1', ${o.ok ?? true}, ${q(o.reason)}, 3, ${o.stale ?? false},
    ${o.host === undefined ? "'clone.io'" : q(o.host)}, ${q(o.rc)}, 'v1')`;
};

describe('migrations', () => {
  let db: Raw;
  beforeEach(async () => {
    db = await fresh();
  });

  it('as nove aplicam em ordem, numeração contínua', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
    expect(files.map((f) => f.slice(0, 3))).toEqual(['001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013', '014', '015', '016', '017', '018', '019']);
    expect(files[0]).toBe('001_retention.sql');
  });

  it('retenção nasce na primeira migration, com 30 dias, e não aceita valor absurdo', async () => {
    const r = await db.query<{ log_days: number }>('select log_days from retention');
    expect(r.rows).toEqual([{ log_days: 30 }]);
    await expect(db.exec('update retention set log_days = 0')).rejects.toThrow();
    await expect(db.exec('update retention set log_days = 4000')).rejects.toThrow();
    await expect(db.exec('insert into retention (singleton, log_days) values (false, 5)')).rejects.toThrow();
  });

  it('purge_logs apaga só o que passou da retenção, nas duas tabelas', async () => {
    await db.exec(decRow('old', { ts: '2020-01-01T00:00:00Z' }));
    await db.exec(decRow('new', { ts: new Date().toISOString() }));
    await db.exec(beaRow('oldb', { ts: '2020-01-01T00:00:00Z' }));
    await db.exec(beaRow('newb', { ts: new Date().toISOString() }));
    const r = await db.query<{ decision_deleted: string; beacon_deleted: string }>('select * from purge_logs()');
    expect(Number(r.rows[0]!.decision_deleted)).toBe(1);
    expect(Number(r.rows[0]!.beacon_deleted)).toBe(1);
    expect((await db.query('select 1 from decision_log')).rows).toHaveLength(1);
    expect((await db.query('select 1 from beacon_log')).rows).toHaveLength(1);
  });
});

describe('índices pedidos', () => {
  it('rcid, rc e host indexados; rcid e rc NÃO únicos', async () => {
    const db = await fresh();
    const idx = await db.query<{ indexname: string; indexdef: string }>(
      `select indexname, indexdef from pg_indexes where tablename in ('decision_log','beacon_log')`,
    );
    const by = Object.fromEntries(idx.rows.map((r) => [r.indexname, r.indexdef]));
    for (const name of ['decision_log_rcid', 'decision_log_host', 'beacon_log_rc', 'beacon_log_host']) {
      expect(by[name], name).toBeDefined();
    }
    expect(by['decision_log_rcid']).not.toMatch(/UNIQUE/);
    expect(by['beacon_log_rc']).not.toMatch(/UNIQUE/);
    expect(by['decision_log_rcid']).toMatch(/rcid/);
    expect(by['beacon_log_rc']).toMatch(/\(rc\)/);
  });

  it('constraints do banco: ENCAMINHAR exige rcid e location; location só em ENCAMINHAR; formato do rcid', async () => {
    const db = await fresh();
    await expect(db.exec(decRow('x1', { decision: 'ENCAMINHAR', rcid: null }))).rejects.toThrow();
    await expect(db.exec(decRow('x2', { rcid: 'RC_MAIUSCULA-1' }))).rejects.toThrow(/rcid_format/);
    await expect(db.exec(decRow('x3', { rcid: 'rc_ab' }))).rejects.toThrow(/rcid_format/);
    await expect(db.exec(decRow('x4', { decision: 'ENCAMINHAR', rcid: 'RC_X-1' }))).rejects.toThrow(/rcid_format/);
    // chegada: COMPLETA com rcid adotado e sem location é permitido
    await db.exec(decRow('ok1', { rcid: 'rc_chegada1' }));
    const sem = decRow('x5', { decision: 'ENCAMINHAR', rcid: 'rc_semdest1' }).replace("'https://meusite.com.br/lp'", 'null');
    await expect(db.exec(sem)).rejects.toThrow(/location_by_decision/);
    const com = decRow('x6', { rcid: 'rc_comloc01' }).replace("'h', 'v1'", "'h', 'v1'").replace(", null, 'h'", ", 'https://x/', 'h'");
    await expect(db.exec(com)).rejects.toThrow(/location_by_decision/);
  });

  it('o mesmo rcid entra duas vezes em decision_log e o mesmo rc em beacon_log', async () => {
    const db = await fresh();
    await db.exec(decRow('a', { decision: 'ENCAMINHAR', rcid: 'rc_dup' }));
    await db.exec(decRow('b', { decision: 'ENCAMINHAR', rcid: 'rc_dup', ts: '2026-12-06T13:00:00Z' }));
    await db.exec(beaRow('a', { rc: 'rc_dup' }));
    await db.exec(beaRow('b', { rc: 'rc_dup', ts: '2026-12-06T13:00:00Z' }));
    expect((await db.query(`select 1 from decision_log where rcid = 'rc_dup'`)).rows).toHaveLength(2);
    expect((await db.query(`select 1 from beacon_log where rc = 'rc_dup'`)).rows).toHaveLength(2);
  });

  it('atr e attribution são jsonb e só aceitam objeto', async () => {
    const db = await fresh();
    const t = await db.query<{ table_name: string; data_type: string }>(
      `select table_name, data_type from information_schema.columns
       where (table_name = 'beacon_log' and column_name = 'atr') or (table_name = 'decision_log' and column_name = 'attribution')`,
    );
    expect(t.rows.map((r) => r.data_type)).toEqual(['jsonb', 'jsonb']);
    await db.exec(beaRow('a'));
    await expect(db.exec(`update beacon_log set atr = '"utm_source=fb"'::jsonb`)).rejects.toThrow();
    await expect(db.exec(`update beacon_log set atr = '[1]'::jsonb`)).rejects.toThrow();
    await db.exec(`update beacon_log set atr = '{"utm_source":"fb"}'::jsonb`);
  });
});

describe('constraints de integridade', () => {
  it('ENCAMINHAR exige rcid, e rcid só existe em ENCAMINHAR', async () => {
    const db = await fresh();
    await expect(db.exec(decRow('x', { decision: 'ENCAMINHAR', rcid: null }))).rejects.toThrow();
    await expect(db.exec(decRow('y', { decision: 'COMPLETA', rcid: 'rc_y' }))).rejects.toThrow();
  });

  it('decision_log: REDUZIDA existe (fase 2) mas ação desconhecida não; score e bucket com faixa; reentrega não duplica', async () => {
    const db = await fresh();
    await db.exec(decRow('z', { decision: 'REDUZIDA', rcid: null })); // aceita; sem location nem rcid
    await expect(db.exec(decRow('z2', { decision: 'REDUZIDA', rcid: null }).replace("'served', 200", "'inventada', 200"))).rejects.toThrow();
    await expect(db.exec(decRow('z3', { decision: 'REDUZIDA', rcid: null }).replace("'REDUZIDA'", "'OUTRA'"))).rejects.toThrow();
    await db.exec(`delete from decision_log where request_id = 'z'`);
    await db.exec(decRow('dup'));
    await expect(db.exec(decRow('dup'))).rejects.toThrow(); // (ts, request_id) é a chave
    await db.exec(`${decRow('dup')} on conflict do nothing`);
    expect((await db.query('select 1 from decision_log')).rows).toHaveLength(1);
    await expect(db.exec(`update decision_log set score = 101`)).rejects.toThrow();
    await expect(db.exec(`update decision_log set bucket = 100`)).rejects.toThrow();
  });

  it('beacon stale não pode ter rc; rejeitado exige motivo; aceito exige host', async () => {
    const db = await fresh();
    await expect(db.exec(beaRow('a', { stale: true, rc: 'rc_x1' }))).rejects.toThrow();
    await db.exec(beaRow('b', { stale: true, rc: null }));
    await expect(db.exec(beaRow('c', { ok: false, reason: null, host: null }))).rejects.toThrow();
    await db.exec(beaRow('d', { ok: false, reason: 'revoked', host: null }));
    await expect(db.exec(beaRow('e', { ok: true, host: null }))).rejects.toThrow();
  });

  it('domains só aceita host normalizado e único', async () => {
    const db = await fresh();
    await db.exec(`insert into domains (host) values ('meusite.com.br')`);
    for (const bad of ['MeuSite.com', 'www.meusite.com', 'a.com:443', 'a.com.', 'a b.com', 'meusite.com.br']) {
      await expect(db.exec(`insert into domains (host) values ('${bad}')`), bad).rejects.toThrow();
    }
  });

  it('config_snapshots: um único ativo', async () => {
    const db = await fresh();
    await db.exec(`insert into config_snapshots (version, body, active) values ('v1', '{}', true)`);
    await db.exec(`insert into config_snapshots (version, body, active) values ('v2', '{}', false)`);
    await expect(db.exec(`insert into config_snapshots (version, body, active) values ('v3', '{}', true)`)).rejects.toThrow();
  });

  it('users: e-mail único sem diferenciar caixa; 2FA ligado exige segredo', async () => {
    const db = await fresh();
    await db.exec(`insert into users (email, password_hash, role, account_id) values ('A@x.com', 'h', 'admin', (select id from accounts order by created_at limit 1))`);
    await expect(db.exec(`insert into users (email, password_hash, role, account_id) values ('a@X.com', 'h', 'viewer', (select id from accounts order by created_at limit 1))`)).rejects.toThrow();
    await expect(
      db.exec(`insert into users (email, password_hash, role, totp_enabled, account_id) values ('b@x.com', 'h', 'admin', true, (select id from accounts order by created_at limit 1))`),
    ).rejects.toThrow();
  });

  it('audit_log é append-only', async () => {
    const db = await fresh();
    await db.exec(`insert into audit_log (actor_label, entity, action, diff) values ('joao', 'settings', 'update', '[]')`);
    await expect(db.exec(`update audit_log set actor_label = 'outro'`)).rejects.toThrow(/append-only/);
    await expect(db.exec(`delete from audit_log`)).rejects.toThrow(/append-only/);
    await expect(db.exec(`insert into audit_log (actor_label, entity, action, diff) values ('x', 'y', 'update', '{}')`)).rejects.toThrow();
  });

  it('rules: ativa exige dry-run; posições trocam dentro de uma transação', async () => {
    const db = await fresh();
    const ins = (n: number, pos: number, extra = '') =>
      `insert into rules (position, name, condition, action${extra ? ', ' + extra.split('|')[0] : ''})
       values (${pos}, 'r${n}', '{}', 'COMPLETA'${extra ? ', ' + extra.split('|')[1] : ''})`;
    await expect(db.exec(ins(1, 1, "status|'active'"))).rejects.toThrow();
    await db.exec(ins(1, 1));
    await db.exec(ins(2, 2));
    await db.exec(`begin; update rules set position = 2 where name = 'r1'; update rules set position = 1 where name = 'r2'; commit;`);
    const r = await db.query<{ name: string }>('select name from rules order by position');
    expect(r.rows.map((x) => x.name)).toEqual(['r2', 'r1']);
    await expect(db.exec(`insert into rules (position, name, condition, action) values (1, 'dup', '{}', 'COMPLETA')`)).rejects.toThrow();
  });
});
