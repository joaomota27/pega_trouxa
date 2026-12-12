import { describe, expect, it } from 'vitest';
import { handleQueue, type QueueBatch } from '../src/consumer';

function batch(n: number) {
  const calls = { ack: 0, retry: 0 };
  const b: QueueBatch = {
    messages: Array.from({ length: n }, (_, i) => ({ body: { kind: 'beacon', i } })),
    ackAll: () => void calls.ack++,
    retryAll: () => void calls.retry++,
  };
  return { b, calls };
}
const ENV = { INGEST_URL: 'https://painel.example/api/ingest', INGEST_TOKEN: 't'.repeat(40) };
const respond = (status: number) => () => Promise.resolve(new Response('{}', { status }));

describe('consumidor da fila', () => {
  it('2xx: confirma, manda Bearer e o corpo { rows }', async () => {
    const seen: Array<{ url: string; auth: string | null; body: { rows: unknown[] } }> = [];
    const { b, calls } = batch(3);
    await handleQueue(b, ENV, undefined, (url, init) => {
      seen.push({ url, auth: new Headers(init.headers).get('authorization'), body: JSON.parse(String(init.body)) });
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    expect(calls).toEqual({ ack: 1, retry: 0 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: ENV.INGEST_URL, auth: `Bearer ${ENV.INGEST_TOKEN}` });
    expect(seen[0]?.body.rows).toHaveLength(3);
  });

  it('lote grande é fatiado em blocos de 100', async () => {
    const sizes: number[] = [];
    const { b, calls } = batch(250);
    await handleQueue(b, ENV, undefined, (_u, init) => {
      sizes.push((JSON.parse(String(init.body)) as { rows: unknown[] }).rows.length);
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    expect(sizes).toEqual([100, 100, 50]);
    expect(calls).toEqual({ ack: 1, retry: 0 });
  });

  it('5xx e falha de rede: devolve o lote à fila (retry), sem confirmar', async () => {
    for (const f of [respond(503), () => Promise.reject(new Error('rede'))]) {
      const errs: string[] = [];
      const { b, calls } = batch(2);
      await handleQueue(b, ENV, (m) => errs.push(m), f);
      expect(calls).toEqual({ ack: 0, retry: 1 });
      expect(errs).toHaveLength(1);
    }
  });

  it('4xx (token errado, lote malformado): confirma e registra, para não travar a fila', async () => {
    for (const status of [400, 401, 413]) {
      const errs: string[] = [];
      const { b, calls } = batch(2);
      await handleQueue(b, ENV, (m) => errs.push(m), respond(status));
      expect(calls).toEqual({ ack: 1, retry: 0 });
      expect(errs[0]).toContain(String(status));
    }
  });

  it('sem INGEST_URL/INGEST_TOKEN: não perde log, devolve o lote', async () => {
    const { b, calls } = batch(2);
    const errs: string[] = [];
    await handleQueue(b, {}, (m) => errs.push(m), respond(200));
    expect(calls).toEqual({ ack: 0, retry: 1 });
    expect(errs).toHaveLength(1);
  });
});
