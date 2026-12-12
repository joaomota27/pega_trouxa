import { describe, expect, it } from 'vitest';
import {
  beaconConsistent,
  decide,
  isRecoveryHost,
  makeRcid,
  MemoryLedger,
  parseBeacon,
  parseConfig,
  RCID_RE,
  rcidFromSearch,
  replay,
  type BeaconV1,
} from '../src';
import { cfg, req } from './helpers';

const GOOD = 'rc_lx3k9z1a2b';

describe('makeRcid: gerador único', () => {
  it('é base36 no formato do snippet, mesmo com cf-ray cru (maiúscula e hífen)', () => {
    for (const id of ['r1', '8a1b2c3d4e5f6789-GRU', 'ÁÉ', '', 'x'.repeat(500)]) {
      expect(makeRcid(Date.UTC(2026, 11, 6), id)).toMatch(RCID_RE);
    }
  });
  it('é puro: mesma entrada, mesma saída (o replay reexecuta decide)', () => {
    expect(makeRcid(1_800_000_000_000, 'abc')).toBe(makeRcid(1_800_000_000_000, 'abc'));
    expect(makeRcid(1_800_000_000_000, 'abc')).not.toBe(makeRcid(1_800_000_000_001, 'abc'));
    expect(makeRcid(1_800_000_000_000, 'abc')).not.toBe(makeRcid(1_800_000_000_000, 'abd'));
  });
  it('ENCAMINHAR com cf-ray real gera rcid válido e a location o leva', async () => {
    const l = new MemoryLedger();
    await decide(req({ requestId: '8a1b2c3d4e5f6789-GRU' }), cfg(), l);
    const r = await decide(req({ requestId: '8a1b2c3d4e5f6790-GRU' }), cfg(), l);
    expect(r.decision).toBe('ENCAMINHAR');
    expect(r.rcid).toMatch(RCID_RE);
    expect(new URL(r.location!).searchParams.get('rcid')).toBe(r.rcid);
  });
});

describe('rcidFromSearch', () => {
  it('aceita válido, com ou sem "?"', () => {
    expect(rcidFromSearch(`?utm_source=fb&rcid=${GOOD}`)).toBe(GOOD);
    expect(rcidFromSearch(`rcid=${GOOD}`)).toBe(GOOD);
  });
  it('inválido ou ausente é ignorado', () => {
    for (const bad of ['rc_', 'rc_ab', 'RC_ABC123', 'rc_a-b', 'xyz', 'rc_' + 'a'.repeat(41), '']) {
      expect(rcidFromSearch(`?rcid=${encodeURIComponent(bad)}`)).toBeNull();
    }
    expect(rcidFromSearch('')).toBeNull();
    expect(rcidFromSearch('?utm_source=fb')).toBeNull();
  });
});

describe('chegada no host de recuperação: adota o rcid', () => {
  const arrive = (over: Parameters<typeof req>[0] = {}) =>
    req({ host: 'rec.example', path: `/?utm_source=fb&rcid=${GOOD}`, ...over });

  it('isRecoveryHost compara o host normalizado (porta, www, caixa)', () => {
    expect(isRecoveryHost('REC.example:443', 'https://rec.example/lp')).toBe(true);
    expect(isRecoveryHost('www.rec.example', 'https://rec.example/lp')).toBe(true);
    expect(isRecoveryHost('sub.rec.example', 'https://rec.example/lp')).toBe(false);
    expect(isRecoveryHost('clone.example', 'https://rec.example/lp')).toBe(false);
    expect(isRecoveryHost('rec.example', 'nao-url')).toBe(false);
  });

  it('rcid válido na chegada vira record.rcid (COMPLETA own_host, sem location)', async () => {
    const r = await decide(arrive(), cfg(), new MemoryLedger());
    expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'own_host', origin: 'own', rcid: GOOD, location: null });
  });

  it('rcid inválido na chegada é ignorado (null), a decisão não muda', async () => {
    for (const bad of ['RC_UPPER', 'rc_', 'rc_a b', 'rc_' + 'a'.repeat(41)]) {
      const r = await decide(arrive({ path: `/?rcid=${encodeURIComponent(bad)}` }), cfg(), new MemoryLedger());
      expect(r.rcid).toBeNull();
      expect(r.reason).toBe('own_host');
    }
  });

  it('adota ANTES dos retornos: bloqueio de IA e allowlist também gravam o rcid', async () => {
    const ai = await decide(arrive({ headers: { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' } }), cfg(), new MemoryLedger());
    expect(ai).toMatchObject({ reason: 'safe_unavailable', decision: 'COMPLETA', rcid: GOOD });
    // com página segura a decisão é REDUZIDA, que nunca leva rcid
    const ai2 = await decide(arrive({ headers: { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' } }), cfg({ safePages: { 'rec.example': 'https://seguro.example/p' } }), new MemoryLedger());
    expect(ai2).toMatchObject({ decision: 'REDUZIDA', reason: 'ai_policy', rcid: null });
    const al = await decide(arrive({ headers: { 'user-agent': 'facebookexternalhit/1.1' } }), cfg(), new MemoryLedger());
    expect(al).toMatchObject({ reason: 'allowlist', rcid: GOOD });
  });

  it('só no host de recuperação: outro host próprio ou clone com rcid na query não adota', async () => {
    const own = await decide(req({ host: 'meusite.com.br', path: `/?rcid=${GOOD}` }), cfg(), new MemoryLedger());
    expect(own.rcid).toBeNull();
    const clone = await decide(req({ host: 'clone.example', path: `/?rcid=${GOOD}` }), cfg(), new MemoryLedger());
    expect(clone.rcid).toBeNull();
  });

  it('em ENCAMINHAR o rcid é gerado, nunca copiado da query', async () => {
    const l = new MemoryLedger();
    await decide(req({ path: `/?rcid=${GOOD}` }), cfg(), l);
    const r = await decide(req({ requestId: 'r2', path: `/?rcid=${GOOD}` }), cfg(), l);
    expect(r.decision).toBe('ENCAMINHAR');
    expect(r.rcid).toBe(makeRcid(r.ts, 'r2'));
    expect(r.rcid).not.toBe(GOOD);
  });

  it('o replay reproduz a chegada e acusa rcid adulterado', async () => {
    const input = arrive();
    const record = await decide(input, cfg(), new MemoryLedger());
    expect((await replay({ input, record }, cfg())).ok).toBe(true);
    const forged = { ...record, rcid: 'rc_forjado1' };
    const out = await replay({ input, record: forged }, cfg());
    expect(out.ok).toBe(false);
    expect(out.diff.join(' ')).toMatch(/rcid/);
  });
});

describe('beacon: d = r && b < PCT', () => {
  const rules = { minVersion: 2, currentVersion: 3, ownHosts: ['meusite.com.br'] };
  const body = { v: 3, host: 'clone.io', b: 31, tz: 'UTC', sw: 390, rc: GOOD, atr: '' };
  const bc = (over: Record<string, unknown>, pct: number): boolean => {
    const p = parseBeacon(JSON.stringify({ ...body, ...over }), rules);
    if (!p.ok) throw new Error(p.reason);
    return beaconConsistent(p.beacon as BeaconV1, pct);
  };

  it('primeiro hit (r=0): d=0 é o consistente, d=1 não, mesmo com b < PCT', () => {
    expect(bc({ r: 0, d: 0 }, 50)).toBe(true);
    expect(bc({ r: 0, d: 1 }, 50)).toBe(false);
  });
  it('retorno (r=1): d=1 só se b < PCT', () => {
    expect(bc({ r: 1, d: 1 }, 50)).toBe(true);
    expect(bc({ r: 1, d: 0 }, 50)).toBe(false);
    expect(bc({ r: 1, d: 0 }, 10)).toBe(true); // b=31 >= 10
    expect(bc({ r: 1, d: 1 }, 10)).toBe(false);
  });
  it('sem r no corpo (snippet antigo): cai no critério só do bucket', () => {
    expect(bc({ d: 1 }, 50)).toBe(true);
    expect(bc({ d: 0 }, 50)).toBe(false);
  });
});

describe('ENCAMINHAR nunca sai sem destino', () => {
  const twice = async (recoveryUrl: string) => {
    const l = new MemoryLedger();
    const c = cfg({ recoveryUrl });
    await decide(req(), c, l);
    return decide(req({ requestId: 'r2' }), c, l);
  };
  it('recoveryUrl http, lixo ou vazio no pipeline: COMPLETA no_destination, sem location nem rcid', async () => {
    for (const bad of ['http://x/', 'nao-url', '', 'ftp://rec.example/']) {
      const r = await twice(bad);
      expect(r).toMatchObject({ decision: 'COMPLETA', reason: 'no_destination', location: null, rcid: null });
      expect(r.effectivePct).not.toBeNull(); // a alocação rodou; só o destino faltou
    }
  });
  it('o mesmo fluxo com https válido continua ENCAMINHAR com location', async () => {
    const r = await twice('https://rec.example/lp');
    expect(r).toMatchObject({ decision: 'ENCAMINHAR', reason: 'alloc_hit' });
    expect(r.location).not.toBeNull();
  });
  it('replay de no_destination reproduz', async () => {
    const l = new MemoryLedger();
    const c = cfg({ recoveryUrl: 'http://x/' });
    await decide(req(), c, l);
    const input = req({ requestId: 'r2' });
    const record = await decide(input, c, l);
    expect((await replay({ input, record }, c)).ok).toBe(true);
  });
});

describe('replay da chegada com rcid adotado', () => {
  it('diff vazio: rcid adotado com location null não diverge', async () => {
    const input = req({ host: 'rec.example', path: `/?rcid=${GOOD}` });
    const record = await decide(input, cfg(), new MemoryLedger());
    expect(record).toMatchObject({ rcid: GOOD, location: null });
    const out = await replay({ input, record }, cfg());
    expect(out.diff).toEqual([]);
    expect(out.ok).toBe(true);
  });
});

describe('recoveryUrl com www: a MESMA normalização na carga e na adoção', () => {
  const www = cfg({ ownHosts: ['meusite.com.br'], recoveryUrl: 'https://www.meusite.com.br/lp' });
  it('passa na carga', () => {
    expect(parseConfig({ version: 'v', ownHosts: ['meusite.com.br'], recoveryUrl: 'https://www.meusite.com.br/lp' })).not.toBeNull();
    expect(parseConfig({ version: 'v', ownHosts: ['www.meusite.com.br'], recoveryUrl: 'https://meusite.com.br/lp' })).not.toBeNull();
  });
  it('e adota nas duas grafias do host da requisição', async () => {
    for (const host of ['meusite.com.br', 'www.meusite.com.br', 'WWW.MeuSite.com.br:443']) {
      const r = await decide(req({ host, path: `/lp?rcid=${GOOD}` }), www, new MemoryLedger());
      expect(r.rcid).toBe(GOOD);
    }
  });
});
