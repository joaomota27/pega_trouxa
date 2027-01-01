import { decide, defaultConfig, makeRcid, MemoryLedger, parseBeacon, type EdgeLogRow } from '@desvio/core';
import type { Sql } from '@desvio/db';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleIngest } from '../src/lib/ingest';
import { testDb } from './db';

const TOKEN = 'a'.repeat(40);
let q: Sql;
beforeEach(async () => {
  q = await testDb();
});

const cfg = defaultConfig({ version: 'v1', ownHosts: ['meusite.com.br'], recoveryUrl: 'https://meusite.com.br/', allocation: { paused: false, globalPct: 100, epoch: 1, hourlyCap: 1000, ttlSec: 86400 } });
const HEADERS = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/124.0.0.0 Safari/537.36', accept: 'text/html', 'accept-language': 'pt-BR', 'accept-encoding': 'gzip' };

async function rows(): Promise<EdgeLogRow[]> {
  const l = new MemoryLedger();
  const out: EdgeLogRow[] = [];
  for (const [i, host] of ['clone.io', 'clone.io', 'meusite.com.br'].entries()) {
    const input = { requestId: `r${i}`, ts: 1_800_000_000_000 + i, host, ip: '203.0.113.9', path: '/lp?utm_source=fb', headers: HEADERS };
    const record = await decide(input, cfg, l);
    out.push({ kind: 'decision', input, record, action: record.decision === 'ENCAMINHAR' ? 'redirected' : 'served', status: record.decision === 'ENCAMINHAR' ? 302 : 200 });
  }
  const p = parseBeacon(JSON.stringify({ v: 3, host: 'clone.io', b: 5, d: 1, r: 0, tz: 'UTC', sw: 390, rc: 'rc_abc123xy', atr: 'utm_source=fb' }), { minVersion: 1, currentVersion: 3, ownHosts: ['meusite.com.br'] });
  if (!p.ok) throw new Error('beacon');
  out.push({ kind: 'beacon', ts: 1_800_000_000_100, requestId: 'b1', fp: 'fp', country: null, asn: null, ok: true, reason: null, beacon: p.beacon, consistent: true, configVersion: 'v1' });
  return out;
}

const post = (body: unknown, token: string | null = TOKEN, extra: Record<string, string> = {}) =>
  new Request('https://painel.example/api/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('POST /api/ingest', () => {
  it('sem INGEST_TOKEN configurado: 503 e nada é aceito', async () => {
    expect((await handleIngest(post({ rows: [] }), q, null)).status).toBe(503);
  });

  it('token ausente ou errado: 401 e nada gravado', async () => {
    const r = await rows();
    expect((await handleIngest(post({ rows: r }, null), q, TOKEN)).status).toBe(401);
    expect((await handleIngest(post({ rows: r }, 'b'.repeat(40)), q, TOKEN)).status).toBe(401);
    expect((await handleIngest(post({ rows: r }, TOKEN.slice(0, -1)), q, TOKEN)).status).toBe(401);
    expect(await q.query('select 1 from decision_log')).toHaveLength(0);
  });

  it('lote válido grava decisões e beacons; reenviar o mesmo lote não duplica', async () => {
    const batch = await rows();
    const a = await handleIngest(post({ rows: batch }), q, TOKEN);
    expect(a.status).toBe(200);
    expect(await a.json()).toEqual({ decisions: 3, beacons: 1, clicks: 0 });
    const b = await handleIngest(post({ rows: batch }), q, TOKEN);
    expect(await b.json()).toEqual({ decisions: 0, beacons: 0, clicks: 0 });
    expect(await q.query('select 1 from decision_log')).toHaveLength(3);
    expect(await q.query('select 1 from beacon_log')).toHaveLength(1);
    const [enc] = await q.query<{ rcid: string; location: string }>(`select rcid, location from decision_log where decision = 'ENCAMINHAR'`);
    expect(enc?.rcid).toBe(makeRcid(1_800_000_000_001, 'r1'));
  });

  it('lote vazio é aceito; lixo, formato errado e lote grande são 400/413', async () => {
    expect(await (await handleIngest(post({ rows: [] }), q, TOKEN)).json()).toEqual({ decisions: 0, beacons: 0, clicks: 0 });
    expect((await handleIngest(post('não é json'), q, TOKEN)).status).toBe(400);
    expect((await handleIngest(post({}), q, TOKEN)).status).toBe(400);
    expect((await handleIngest(post({ rows: 'x' }), q, TOKEN)).status).toBe(400);
    expect((await handleIngest(post({ rows: [{ kind: 'xyz' }] }), q, TOKEN)).status).toBe(400);
    expect((await handleIngest(post({ rows: Array.from({ length: 101 }, () => ({ kind: 'beacon' })) }), q, TOKEN)).status).toBe(400);
    expect((await handleIngest(post({ rows: [] }, TOKEN, { 'content-length': '5000000' }), q, TOKEN)).status).toBe(413);
  });

  it('uma linha ruim recusa o lote inteiro, sem gravar parte dele', async () => {
    const batch = await rows();
    const bad = structuredClone(batch);
    (bad[1] as { record: { score: number } }).record.score = 500;
    const res = await handleIngest(post({ rows: bad }), q, TOKEN);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/linha 1.*score/);
    expect(await q.query('select 1 from decision_log')).toHaveLength(0);
  });

  it('rcid: ENCAMINHAR sem rcid, rcid fora do formato e location em COMPLETA são recusados antes do banco', async () => {
    const enc = async (f: (rec: Record<string, unknown>) => void, idx: number) => {
      const batch = await rows();
      f((batch[idx] as unknown as { record: Record<string, unknown> }).record);
      return (await handleIngest(post({ rows: batch }), q, TOKEN)).status;
    };
    expect(await enc((r) => { r['rcid'] = null; }, 1)).toBe(400); // ENCAMINHAR exige rcid
    expect(await enc((r) => { r['location'] = null; }, 1)).toBe(400); // ENCAMINHAR exige location
    expect(await enc((r) => { r['rcid'] = 'RC_X-1'; }, 0)).toBe(400); // formato
    expect(await enc((r) => { r['rcid'] = 'rc_ab'; }, 0)).toBe(400); // curto demais
    expect(await enc((r) => { r['location'] = 'https://x/'; }, 0)).toBe(400); // location só em ENCAMINHAR
    expect(await enc((r) => { r['rcid'] = 'rc_chegada1'; }, 0)).toBe(200); // chegada adotada: permitido em COMPLETA
  });
});
