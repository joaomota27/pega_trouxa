import { describe, expect, it } from 'vitest';
import { decide, FailingLedger, MemoryLedger, replay, type DecisionRecord, type LogRow } from '../src';
import { cfg, req } from './helpers';

describe('pipeline', () => {
  it('clone a 100%: 1º hit COMPLETA, 2º ENCAMINHAR', async () => {
    const l = new MemoryLedger();
    const c = cfg();
    const a = await decide(req(), c, l);
    const b = await decide(req({ requestId: 'r2' }), c, l);
    expect(a.decision).toBe('COMPLETA');
    expect(a.reason).toBe('first_hit');
    expect(b.decision).toBe('ENCAMINHAR');
    expect(b.origin).toBe('clone');
  });

  it('host próprio nunca é encaminhado', async () => {
    const l = new MemoryLedger();
    const r1 = await decide(req({ host: 'meusite.com.br' }), cfg(), l);
    const r2 = await decide(req({ host: 'www.meusite.com.br' }), cfg(), l);
    expect(r1.reason).toBe('own_host');
    expect(r2.decision).toBe('COMPLETA');
  });

  it('plataformas de anúncio recebem SEMPRE completa, a 100% e em retorno', async () => {
    const l = new MemoryLedger();
    const c = cfg();
    const uas = ['facebookexternalhit/1.1', 'Mozilla/5.0 (compatible; Googlebot/2.1)', 'Facebot'];
    for (const ua of uas) {
      for (let i = 0; i < 3; i++) {
        const r = await decide(req({ headers: { 'user-agent': ua } }), c, l);
        expect(r.decision).toBe('COMPLETA');
        expect(r.reason).toBe('allowlist');
      }
    }
  });

  it('ASN Meta é allowlist; referer forjado em query não conta', async () => {
    const l = new MemoryLedger();
    const meta = await decide(req({ asn: 32934 }), cfg(), l);
    expect(meta.rule).toBe('platform_asn');
    const fake = await decide(
      req({ headers: { referer: 'https://evil.example/?x=facebook.com/ads' } }),
      cfg(),
      l,
    );
    expect(fake.reason).not.toBe('allowlist');
  });

  it('allowlist própria e de cliente (CIDR)', async () => {
    const l = new MemoryLedger();
    const c = cfg({ ownIps: ['198.51.100.0/24'], clientAsns: [64999] });
    expect((await decide(req({ ip: '198.51.100.77' }), c, l)).rule).toBe('own_ip');
    expect((await decide(req({ asn: 64999 }), c, l)).rule).toBe('client_asn');
  });

  it('crawler de IA: política "block" manda para a página segura; sem ela, COMPLETA safe_unavailable', async () => {
    const ua = { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1)' };
    const r = await decide(req({ headers: ua }), cfg(), new MemoryLedger());
    expect(r.policy.action).toBe('block');
    expect(r.policy.crawler).toBe('GPTBot');
    expect(r.decision).toBe('COMPLETA');
    expect(r.reason).toBe('safe_unavailable');
    const s = await decide(req({ headers: ua }), cfg({ safePages: { 'clone.example': 'https://seguro.example/p' } }), new MemoryLedger());
    expect(s).toMatchObject({ decision: 'REDUZIDA', reason: 'ai_policy', location: 'https://seguro.example/p' });
  });

  it('crawler de IA com política allow passa pelo fluxo normal', async () => {
    const r = await decide(
      req({ headers: { 'user-agent': 'GPTBot/1.1' } }),
      cfg({ aiPolicy: 'allow' }),
      new MemoryLedger(),
    );
    expect(r.policy.action).not.toBe('block');
  });

  it('score alto só aplica rate limit, nunca bloqueia', async () => {
    const r = await decide(
      req({ headers: { 'user-agent': 'python-requests/2.31.0' }, asn: 16509 }),
      cfg(),
      new MemoryLedger(),
    );
    expect(r.score).toBeGreaterThanOrEqual(70);
    expect(r.policy.action).toBe('rate_limit');
  });

  it('fase 1 nunca produz REDUZIDA', async () => {
    const l = new MemoryLedger();
    const uas = ['curl/8', 'GPTBot', 'facebookexternalhit/1.1', 'HeadlessChrome/120', undefined];
    for (const ua of uas) {
      for (let i = 0; i < 3; i++) {
        const r = await decide(req(ua ? { headers: { 'user-agent': ua } } : {}), cfg(), l);
        expect(['COMPLETA', 'ENCAMINHAR']).toContain(r.decision);
      }
    }
  });
});

describe('replay', () => {
  it('reproduz decisões a partir do log, incluindo estado do ledger', async () => {
    const l = new MemoryLedger();
    const c = cfg();
    const rows: LogRow[] = [];
    for (let i = 0; i < 4; i++) {
      const input = req({ requestId: `r${i}` });
      rows.push({ input, record: await decide(input, c, l) });
    }
    for (const row of rows) {
      const res = await replay(row, c);
      expect(res.diff).toEqual([]);
      expect(res.ok).toBe(true);
    }
  });

  it('detecta divergência quando a config muda', async () => {
    const l = new MemoryLedger();
    const input = req();
    await decide(input, cfg(), l);
    const input2 = req({ requestId: 'r2' });
    const record = await decide(input2, cfg(), l);
    expect(record.decision).toBe('ENCAMINHAR');
    const res = await replay({ input: input2, record }, cfg({}, 0));
    expect(res.ok).toBe(false);
    expect(res.diff.some((d) => d.startsWith('decision'))).toBe(true);
  });

  it('detecta log adulterado', async () => {
    const l = new MemoryLedger();
    const input = req();
    const record = await decide(input, cfg(), l);
    const tampered: DecisionRecord = { ...record, decision: 'ENCAMINHAR' };
    expect((await replay({ input, record: tampered }, cfg())).ok).toBe(false);
  });
});

describe('falha do ledger', () => {
  const broken = new FailingLedger('LEDGER_DOWN');

  it('abre para COMPLETA e o replay reproduz', async () => {
    const input = req();
    const record = await decide(input, cfg(), broken);
    expect(record.decision).toBe('COMPLETA');
    expect(record.reason).toBe('ledger_error');
    expect(record.obs.error).toBe('LEDGER_DOWN');
    expect((await replay({ input, record }, cfg())).ok).toBe(true);
  });
});
