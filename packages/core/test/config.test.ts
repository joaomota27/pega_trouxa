import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig } from '../src';

const good = {
  version: 'v1',
  ownHosts: ['meusite.com.br', 'rec.example'],
  recoveryUrl: 'https://rec.example/',
  allocation: { globalPct: 250, hourlyCap: 10, ttlSec: 5 },
  weights: { ua_automation: 40, inventado: 99 },
  aiPolicy: 'xx',
};

describe('parseConfig', () => {
  it('aceita, clampa e descarta lixo', () => {
    const c = parseConfig(good);
    expect(c).not.toBeNull();
    expect(c?.allocation.globalPct).toBe(100);
    expect(c?.allocation.ttlSec).toBe(60);
    expect(c?.weights).toEqual({ ua_automation: 40 });
    expect(c?.aiPolicy).toBe('block');
  });

  it('recusa quando o essencial falta ou é inseguro', () => {
    expect(parseConfig(null)).toBeNull();
    expect(parseConfig({ ...good, ownHosts: [] })).toBeNull();
    expect(parseConfig({ ...good, version: 1 })).toBeNull();
    expect(parseConfig({ ...good, recoveryUrl: 'http://rec.example/' })).toBeNull();
    expect(parseConfig({ ...good, recoveryUrl: 'nao-url' })).toBeNull();
  });
});

describe('parseConfig: recoveryUrl tem que ser domínio próprio', () => {
  it('host fora de ownHosts estoura na carga com ConfigError', () => {
    expect(() => parseConfig({ ...good, recoveryUrl: 'https://outro.example/lp' })).toThrow(ConfigError);
    expect(() => parseConfig({ ...good, recoveryUrl: 'https://outro.example/lp' })).toThrow(/recoveryUrl.*outro\.example.*ownHosts/);
  });
  it('domínio próprio, subdomínio e www passam', () => {
    for (const u of ['https://rec.example/', 'https://x.rec.example/lp', 'https://www.meusite.com.br/']) {
      expect(parseConfig({ ...good, recoveryUrl: u })?.recoveryUrl).toBe(u);
    }
  });
  it('ordem das chaves não importa: recoveryUrl antes de ownHosts, e ao contrário', () => {
    const a = { recoveryUrl: 'https://rec.example/lp', ownHosts: ['rec.example'], version: 'v1' };
    const b = { version: 'v1', ownHosts: ['rec.example'], recoveryUrl: 'https://rec.example/lp' };
    expect(parseConfig(a)).toEqual(parseConfig(b));
    expect(parseConfig(a)?.recoveryUrl).toBe('https://rec.example/lp');
  });
  it('http://x/ devolve null (a config inteira cai e o edge só repassa: nada de 302)', () => {
    expect(parseConfig({ ...good, recoveryUrl: 'http://x/' })).toBeNull();
  });
  it('http e lixo continuam null (não é ConfigError)', () => {
    expect(parseConfig({ ...good, recoveryUrl: 'http://rec.example/' })).toBeNull();
    expect(parseConfig({ ...good, recoveryUrl: 'nao-url' })).toBeNull();
  });
});

describe('parseConfig: allowlist de IP é IPv4-only', () => {
  const bad = (over: Record<string, unknown>) => () => parseConfig({ ...good, ...over });

  it("'::1/128' estoura na carga", () => {
    expect(bad({ ownIps: ['::1/128'] })).toThrow(ConfigError);
    expect(bad({ clientIps: ['::1/128'] })).toThrow(/clientIps/);
  });

  it('IPv6 comum e IPv4 mapeado estouram', () => {
    expect(bad({ ownIps: ['2001:db8::/32'] })).toThrow(ConfigError);
    expect(bad({ ownIps: ['::ffff:1.2.3.4'] })).toThrow(ConfigError);
    expect(bad({ clientIps: ['::ffff:1.2.3.4/120'] })).toThrow(ConfigError);
  });

  it('máscara fora de 0-32 e formatos quebrados estouram', () => {
    for (const e of ['10.0.0.0/33', '10.0.0.0/-1', '10.0.0.0/', '10.0.0.0/abc', '10.0.0.0/8/8', '999.0.0.1', 'host.com']) {
      expect(bad({ ownIps: [e] })).toThrow(ConfigError);
    }
  });

  it('IPv4 e CIDR válidos passam', () => {
    const c = parseConfig({ ...good, ownIps: ['10.0.0.1', '10.0.0.0/8', '0.0.0.0/0', '1.2.3.4/32'], clientIps: ['203.0.113.0/24'] });
    expect(c?.ownIps).toHaveLength(4);
  });
});
