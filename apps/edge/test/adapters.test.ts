import { LedgerError } from '@desvio/core';
import { describe, expect, it } from 'vitest';
import { KvConfigSource } from '../src/adapters/kv-config';
import { UpstashLedger } from '../src/adapters/upstash';
import { makeUpstream } from '../src/upstream';

function fakeFetch(results: unknown[][], seen: Array<{ url: string; body: unknown; auth: string | null }> = []) {
  let i = 0;
  const f = (url: string, init: RequestInit) => {
    seen.push({
      url,
      body: JSON.parse(String(init.body)),
      auth: new Headers(init.headers).get('authorization'),
    });
    const r = results[i++] ?? [];
    return Promise.resolve(new Response(JSON.stringify(r.map((result) => ({ result }))), { status: 200 }));
  };
  return { f, seen };
}

describe('UpstashLedger', () => {
  it('touch: SET NX EX; OK = new, null = returning', async () => {
    const { f, seen } = fakeFetch([['OK'], [null]]);
    const l = new UpstashLedger('https://r.example/', 'tok', 20, f);
    expect(await l.touch('abc', 86400)).toBe('new');
    expect(await l.touch('abc', 86400)).toBe('returning');
    expect(seen[0]).toEqual({
      url: 'https://r.example/pipeline',
      body: [['SET', 'fp:abc', '1', 'NX', 'EX', 86400]],
      auth: 'Bearer tok',
    });
  });

  it('incr: INCR + EXPIRE NX no mesmo pipeline', async () => {
    const { f, seen } = fakeFetch([[7, 0]]);
    const l = new UpstashLedger('https://r.example', 'tok', 20, f);
    expect(await l.incr('spin:clone:2026120612', 7200)).toBe(7);
    expect(seen[0]?.body).toEqual([
      ['INCR', 'spin:clone:2026120612'],
      ['EXPIRE', 'spin:clone:2026120612', 7200, 'NX'],
    ]);
  });

  it('timeout aborta e lança', async () => {
    const slow = (_u: string, init: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        init.signal?.addEventListener('abort', () => rej(new Error('aborted')));
      });
    const l = new UpstashLedger('https://r.example', 'tok', 5, slow);
    await expect(l.touch('a', 60)).rejects.toMatchObject({ code: 'LEDGER_TIMEOUT' });
  });

  it('HTTP de erro e erro de comando lançam', async () => {
    const bad = () => Promise.resolve(new Response('no', { status: 500 }));
    await expect(new UpstashLedger('https://r', 't', 20, bad).touch('a', 60)).rejects.toMatchObject({
      code: 'LEDGER_DOWN',
      message: 'upstash_500',
    });
    const refused = () => Promise.reject(new TypeError('fetch failed'));
    await expect(new UpstashLedger('https://r', 't', 20, refused).touch('a', 60)).rejects.toBeInstanceOf(LedgerError);
    const cmdErr = () => Promise.resolve(new Response(JSON.stringify([{ error: 'WRONGTYPE' }]), { status: 200 }));
    await expect(new UpstashLedger('https://r', 't', 20, cmdErr).incr('k', 60)).rejects.toThrow('WRONGTYPE');
  });
});

describe('KvConfigSource', () => {
  const raw = { version: 'v1', ownHosts: ['a.com'], recoveryUrl: 'https://a.com/' };

  it('cacheia pelo TTL e relê depois', async () => {
    let reads = 0;
    let t = 0;
    const kv = { get: () => (reads++, Promise.resolve(raw)) };
    const s = new KvConfigSource(kv, 'config', 1000, () => t);
    await s.get();
    await s.get();
    expect(reads).toBe(1);
    t = 1001;
    await s.get();
    expect(reads).toBe(2);
  });

  it('IP IPv6 na config: mantém o último válido e REPORTA o erro', async () => {
    const errors: unknown[] = [];
    let current: unknown = raw;
    let t = 0;
    const s = new KvConfigSource({ get: () => Promise.resolve(current) }, 'config', 10, () => t, (e) => errors.push(e));
    expect((await s.get())?.version).toBe('v1');
    current = { ...raw, version: 'v2', ownIps: ['::1/128'] };
    t = 100;
    expect((await s.get())?.version).toBe('v1');
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toMatch(/ConfigError.*ownIps/);
    t = 105; // dentro do TTL: não relê nem reporta de novo
    await s.get();
    expect(errors).toHaveLength(1);
  });

  it('config inválida = null; erro de leitura reaproveita o último válido', async () => {
    expect(await new KvConfigSource({ get: () => Promise.resolve({ lixo: 1 }) }).get()).toBeNull();

    let fail = false;
    let t = 0;
    const kv = { get: () => (fail ? Promise.reject(new Error('kv')) : Promise.resolve(raw)) };
    const s = new KvConfigSource(kv, 'config', 10, () => t);
    expect((await s.get())?.version).toBe('v1');
    fail = true;
    t = 100;
    expect((await s.get())?.version).toBe('v1');
    expect(await new KvConfigSource({ get: () => Promise.reject(new Error('kv')) }).get()).toBeNull();
  });
});

describe('makeUpstream', () => {
  it('reescreve host e preserva caminho e query', async () => {
    const seen: string[] = [];
    const f = ((r: Request) => (seen.push(r.url), Promise.resolve(new Response('ok')))) as unknown as typeof fetch;
    await makeUpstream('https://origem.meusite.com.br', f)(new Request('https://meusite.com.br/p/a?x=1'));
    expect(seen).toEqual(['https://origem.meusite.com.br/p/a?x=1']);
  });

  it('sem ORIGIN_URL repassa a requisição como veio', async () => {
    const seen: string[] = [];
    const f = ((r: Request) => (seen.push(r.url), Promise.resolve(new Response('ok')))) as unknown as typeof fetch;
    await makeUpstream(undefined, f)(new Request('https://meusite.com.br/p'));
    expect(seen).toEqual(['https://meusite.com.br/p']);
  });
});
