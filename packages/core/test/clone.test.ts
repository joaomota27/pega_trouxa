import { describe, expect, it } from 'vitest';
import {
  beaconConsistent,
  buildRecoveryUrl,
  clientBucket,
  isOwnHost,
  parseAttribution,
  parseBeacon,
  snippetDecision,
} from '../src';

/** Cópia literal do hash do snippet de referência (lock.ts). Golden: não editar. */
const h = (s: string) => {
  let x = 5381;
  for (let i = 0; i < s.length; i++) x = (x * 33 ^ s.charCodeAt(i)) >>> 0;
  return x.toString(36);
};

describe('bucket de cliente', () => {
  it('idêntico ao snippet de referência', () => {
    const cases: Array<[string, string, number]> = [
      ['Mozilla/5.0 (iPhone)', 'America/Sao_Paulo', 390],
      ['Mozilla/5.0 (Windows NT 10.0) Chrome/124', 'Europe/Lisbon', 1920],
      ['', '', 0],
    ];
    for (const [ua, tz, sw] of cases) {
      expect(clientBucket(ua, tz, sw)).toBe(parseInt(h(ua + tz + sw), 36) % 100);
    }
  });

  it('decisão local = b < pct', () => {
    expect(snippetDecision(0, 1)).toBe(true);
    expect(snippetDecision(49, 50)).toBe(true);
    expect(snippetDecision(50, 50)).toBe(false);
    expect(snippetDecision(99, 0)).toBe(false);
  });
});

describe('isOwnHost', () => {
  const own = ['meusite.com.br'];
  it('exato, subdomínio, porta e ponto final', () => {
    expect(isOwnHost('meusite.com.br', own)).toBe(true);
    expect(isOwnHost('WWW.MeuSite.com.br:443', own)).toBe(true);
    expect(isOwnHost('meusite.com.br.', own)).toBe(true);
  });
  it('não aceita sufixo enganoso', () => {
    expect(isOwnHost('evilmeusite.com.br', own)).toBe(false);
    expect(isOwnHost('meusite.com.br.evil.io', own)).toBe(false);
  });
});

describe('parseBeacon /o', () => {
  const rules = { minVersion: 2, ownHosts: ['meusite.com.br'] };
  const ok = { v: 2, host: 'clone.io', b: 31, d: 1, tz: 'America/Sao_Paulo', sw: 390, atr: '?utm_source=fb' };

  it('aceita payload válido e ignora fp do corpo na decisão', () => {
    const r = parseBeacon(JSON.stringify({ ...ok, fp: 'xyz' }), rules);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.beacon.b).toBe(31);
  });

  it('revoga versão antiga', () => {
    const r = parseBeacon(JSON.stringify({ ...ok, v: 1 }), rules);
    expect(r).toEqual({ ok: false, reason: 'revoked' });
  });

  it('rejeita host próprio, b fora da faixa, d inválido, lixo', () => {
    expect(parseBeacon(JSON.stringify({ ...ok, host: 'www.meusite.com.br' }), rules)).toMatchObject({ reason: 'own_host' });
    expect(parseBeacon(JSON.stringify({ ...ok, b: 100 }), rules)).toMatchObject({ reason: 'bad_b' });
    expect(parseBeacon(JSON.stringify({ ...ok, d: 2 }), rules)).toMatchObject({ reason: 'bad_d' });
    expect(parseBeacon('not json', rules)).toMatchObject({ reason: 'bad_json' });
    expect(parseBeacon('x'.repeat(3000), rules)).toMatchObject({ reason: 'too_large' });
  });

  it('corta atr em 1024 e confere consistência de d com o percentual', () => {
    const r = parseBeacon(JSON.stringify({ ...ok, atr: 'a'.repeat(1500) }), rules);
    if (!r.ok) throw new Error('esperado ok');
    expect(r.beacon.atr).toHaveLength(1024);
    expect(beaconConsistent(r.beacon, 50)).toBe(true); // b=31 <50 → d=1
    expect(beaconConsistent(r.beacon, 10)).toBe(false); // snippet velho com PCT diferente
  });
});

describe('beacon: rc e atr', () => {
  const rules = { minVersion: 2, ownHosts: ['meusite.com.br'] };
  const base = { v: 3, host: 'clone.io', b: 31, d: 1, r: 1, tz: 'UTC', sw: 390, atr: 'utm_source=fb&rcid=rc_abc123' };

  it('rc válido é mantido; ausente é aceito (snippet antigo)', () => {
    const a = parseBeacon(JSON.stringify({ ...base, rc: 'rc_lx3k9z1a2b' }), rules);
    expect(a.ok && a.beacon.rc).toBe('rc_lx3k9z1a2b');
    const b = parseBeacon(JSON.stringify(base), rules);
    expect(b.ok && b.beacon.rc).toBeUndefined();
  });

  it('rc malformado rejeita o beacon inteiro', () => {
    for (const rc of ['x', 'rc_', 'rc_UPPER', 'rc_a b', 'rc_' + 'a'.repeat(41), 7, null, {}]) {
      expect(parseBeacon(JSON.stringify({ ...base, rc }), rules)).toMatchObject({ ok: false, reason: 'bad_rc' });
    }
  });

  it('parseAttribution: só os cinco, rcid e lixo fora, valor curto', () => {
    expect(parseAttribution('utm_source=fb&utm_campaign=c%20x&fbclid=F&gclid=&ttclid=T&rcid=rc_x&email=a%40b.com')).toEqual({
      utm_source: 'fb',
      utm_campaign: 'c x',
      fbclid: 'F',
      gclid: '',
      ttclid: 'T',
    });
    expect(parseAttribution('?utm_source=fb')).toEqual({ utm_source: 'fb' });
    expect(parseAttribution('')).toEqual({});
    expect(parseAttribution('fbclid=' + 'a'.repeat(900)).fbclid).toHaveLength(256);
  });
});

describe('beacon: stale (snippet antigo)', () => {
  const rules = { minVersion: 1, currentVersion: 3, ownHosts: ['meusite.com.br'] };
  const v2 = { v: 2, host: 'clone.io', b: 31, d: 1, r: 1, tz: 'UTC', sw: 390, atr: '?utm_source=fb&email=a%40b.com' };

  it('v2 é aceito como stale, sem rc, com host preservado (inventário de clones)', () => {
    const r = parseBeacon(JSON.stringify({ ...v2, rc: 'rc_forjado1' }), rules);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.beacon).toMatchObject({ v: 2, stale: true, host: 'clone.io' });
    expect(r.beacon.rc).toBeUndefined();
  });

  it('stale não valida rc: rc lixo não derruba o beacon antigo', () => {
    expect(parseBeacon(JSON.stringify({ ...v2, rc: 12345 }), rules).ok).toBe(true);
  });

  it('versão atual não é stale; abaixo do piso é revogada', () => {
    const cur = parseBeacon(JSON.stringify({ ...v2, v: 3, rc: 'rc_abc123' }), rules);
    expect(cur.ok && cur.beacon).toMatchObject({ stale: false, rc: 'rc_abc123' });
    expect(parseBeacon(JSON.stringify({ ...v2, v: 0 }), rules)).toEqual({ ok: false, reason: 'revoked' });
  });

  it('sem currentVersion nunca há stale', () => {
    const r = parseBeacon(JSON.stringify(v2), { minVersion: 1, ownHosts: [] });
    expect(r.ok && r.beacon.stale).toBe(false);
  });

  it('o atr cru do v2 não vira atribuição: parseAttribution só guarda os cinco', () => {
    expect(parseAttribution(v2.atr)).toEqual({ utm_source: 'fb' });
  });
});

describe('buildRecoveryUrl', () => {
  it('propaga parâmetros de campanha e fixa rcid', () => {
    const u = new URL(
      buildRecoveryUrl(
        'https://rec.example/p?x=1',
        '?utm_source=fb&utm_campaign=c1&fbclid=F&gclid=G&ttclid=T&outro=1&rcid=forjado',
        'rc_123',
      ),
    );
    expect(u.searchParams.get('x')).toBe('1');
    expect(u.searchParams.get('utm_source')).toBe('fb');
    expect(u.searchParams.get('utm_campaign')).toBe('c1');
    expect(u.searchParams.get('fbclid')).toBe('F');
    expect(u.searchParams.get('gclid')).toBe('G');
    expect(u.searchParams.get('ttclid')).toBe('T');
    expect(u.searchParams.get('rcid')).toBe('rc_123');
    expect(u.searchParams.has('outro')).toBe(false);
  });

  it('propaga utm completo e os demais cliques de anúncio', () => {
    const u = new URL(
      buildRecoveryUrl(
        'https://rec.example/',
        '?utm_source=fb&utm_medium=cpc&utm_campaign=c1&utm_term=t&utm_content=img&utm_id=9&utm_creative=ad1&utm_adset=set2&msclkid=M&gbraid=GB&wbraid=WB&li_fat_id=L&twclid=TW&yclid=Y&kwai_click_id=K&outro=1',
        'rc_1',
      ),
    );
    for (const [k, v] of Object.entries({ utm_source: 'fb', utm_medium: 'cpc', utm_campaign: 'c1', utm_term: 't', utm_content: 'img', utm_id: '9', utm_creative: 'ad1', utm_adset: 'set2', msclkid: 'M', gbraid: 'GB', wbraid: 'WB', li_fat_id: 'L', twclid: 'TW', yclid: 'Y', kwai_click_id: 'K' })) {
      expect(u.searchParams.get(k)).toBe(v);
    }
    expect(u.searchParams.get('rcid')).toBe('rc_1');
    expect(u.searchParams.has('outro')).toBe(false);
  });

  it('não sobrescreve parâmetro já fixado no destino', () => {
    const u = new URL(buildRecoveryUrl('https://rec.example/?utm_source=meu', '?utm_source=fb', 'r'));
    expect(u.searchParams.get('utm_source')).toBe('meu');
  });
});
