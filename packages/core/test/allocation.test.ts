import { describe, expect, it } from 'vitest';
import {
  allocate,
  effectivePct,
  hourKey,
  MemoryLedger,
  serverBucket,
  type AllocationConfig,
} from '../src';

const A: AllocationConfig = { paused: false, globalPct: 100, epoch: 1, hourlyCap: 1000, ttlSec: 86400 };
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const hit = (fp: string, l: MemoryLedger, cfg = A) =>
  allocate({ fp, nowMs: NOW, origin: 'clone' }, cfg, l);

describe('alocação', () => {
  it('primeiro hit é COMPLETA mesmo com 100%; segundo entra', async () => {
    const l = new MemoryLedger();
    const first = await hit('fpA', l);
    expect(first.decision).toBe('COMPLETA');
    expect(first.reason).toBe('first_hit');
    const second = await hit('fpA', l);
    expect(second.decision).toBe('ENCAMINHAR');
    expect(second.reason).toBe('alloc_hit');
  });

  it('0% nunca encaminha', async () => {
    const l = new MemoryLedger();
    const cfg = { ...A, globalPct: 0 };
    await hit('fpA', l, cfg);
    for (let i = 0; i < 20; i++) expect((await hit('fpA', l, cfg)).decision).toBe('COMPLETA');
  });

  it('bucket travado: mesmo fingerprint, mesmo lado em todos os retornos', async () => {
    const l = new MemoryLedger();
    const cfg = { ...A, globalPct: 50 };
    const side = new Map<string, string>();
    let enc = 0;
    for (let i = 0; i < 200; i++) await hit(`fp${i}`, l, cfg); // primeiros hits
    for (let round = 0; round < 5; round++) {
      for (let i = 0; i < 200; i++) {
        const r = await hit(`fp${i}`, l, cfg);
        const prev = side.get(`fp${i}`);
        if (prev !== undefined) expect(r.decision).toBe(prev);
        side.set(`fp${i}`, r.decision);
        if (round === 0 && r.decision === 'ENCAMINHAR') enc++;
      }
    }
    expect(enc).toBeGreaterThan(70);
    expect(enc).toBeLessThan(130);
  });

  it('valor efetivo = menor entre global e origem', () => {
    expect(effectivePct(80, 30)).toBe(30);
    expect(effectivePct(20, 90)).toBe(20);
    expect(effectivePct(50)).toBe(50);
  });

  it('teto por hora segura o excedente', async () => {
    const l = new MemoryLedger();
    const cfg = { ...A, hourlyCap: 3 };
    const out: string[] = [];
    for (let i = 0; i < 6; i++) await hit(`fp${i}`, l, cfg);
    for (let i = 0; i < 6; i++) out.push((await hit(`fp${i}`, l, cfg)).reason);
    expect(out.filter((r) => r === 'alloc_hit')).toHaveLength(3);
    expect(out.filter((r) => r === 'hourly_cap')).toHaveLength(3);
  });

  it('pausa mantém COMPLETA, mas registra o fingerprint', async () => {
    const l = new MemoryLedger();
    const cfg = { ...A, paused: true };
    await hit('fpA', l, cfg);
    const r = await hit('fpA', l, cfg);
    expect(r.reason).toBe('alloc_paused');
    expect(r.decision).toBe('COMPLETA');
    // despausar: já é retorno, encaminha direto
    expect((await hit('fpA', l, A)).decision).toBe('ENCAMINHAR');
  });

  it('fingerprint expira após o TTL e volta a ser primeiro hit', async () => {
    let t = 0;
    const l = new MemoryLedger(() => t);
    await hit('fpA', l);
    expect((await hit('fpA', l)).reason).toBe('alloc_hit');
    t += 86400 * 1000 + 1;
    expect((await hit('fpA', l)).reason).toBe('first_hit');
  });

  it('reset de buckets (epoch) redistribui', () => {
    let moved = 0;
    for (let i = 0; i < 200; i++) {
      if (serverBucket(`fp${i}`, 1) !== serverBucket(`fp${i}`, 2)) moved++;
    }
    expect(moved).toBeGreaterThan(150);
  });

  it('chave horária', () => {
    expect(hourKey(NOW)).toBe('2026120612');
  });
});

describe('allocate: touch recebido ou próprio', () => {
  const acfg = { paused: false, globalPct: 100, epoch: 1, hourlyCap: 1000, ttlSec: 86400 };
  it('direto com fp novo (sem touch): first_hit, e o ramo está vivo', async () => {
    const l = new MemoryLedger();
    const r = await allocate({ fp: 'novo', nowMs: 1_800_000_000_000, origin: 'clone' }, acfg, l);
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'first_hit', touch: 'new' });
  });
  it('com touch recebido NÃO toca o ledger de novo: new => first_hit, returning => segue a alocação', async () => {
    let touches = 0;
    const l = { touch: () => { touches++; return Promise.resolve('new' as const); }, incr: () => Promise.resolve(1) };
    expect((await allocate({ fp: 'f', nowMs: 1, origin: 'clone', touch: 'new' }, acfg, l)).reason).toBe('first_hit');
    expect((await allocate({ fp: 'f', nowMs: 1, origin: 'clone', touch: 'returning' }, acfg, l)).reason).toBe('alloc_hit');
    expect(touches).toBe(0);
  });
});
