import { describe, expect, it } from 'vitest';
import { applyProbe, DEFAULT_DATACENTER_ASNS, normalize, scorePhase1 } from '../src';
import { BROWSER_HEADERS } from './helpers';

const ctxFor = (headers: Record<string, string>, asn?: number) => ({
  headers,
  asn,
  datacenterAsns: DEFAULT_DATACENTER_ASNS,
});

describe('score fase 1', () => {
  it('navegador real residencial = 0', () => {
    const r = scorePhase1(normalize(BROWSER_HEADERS), ctxFor(BROWSER_HEADERS, 64500));
    expect(r.score).toBe(0);
    expect(r.signals).toEqual({});
  });

  it('python-requests só com UA passa do limiar de 70', () => {
    const h = { 'user-agent': 'python-requests/2.31.0' };
    const r = scorePhase1(normalize(h), ctxFor(h, 64500));
    expect(r.score).toBeGreaterThanOrEqual(70);
    expect(r.signals.ua_automation).toBe(70);
  });

  it('ASN de datacenter sozinho fica abaixo de 45', () => {
    const r = scorePhase1(normalize(BROWSER_HEADERS), ctxFor(BROWSER_HEADERS, 16509));
    expect(r.signals.asn_datacenter).toBe(30);
    expect(r.score).toBe(30);
  });

  it('Chrome sem hints e sem sec-fetch soma sinais de header', () => {
    const { 'sec-ch-ua': _a, 'sec-fetch-mode': _b, ...h } = BROWSER_HEADERS;
    const r = scorePhase1(normalize(h), ctxFor(h));
    expect(r.signals.hints_missing).toBe(15);
    expect(r.signals.headers_minimal).toBe(10);
  });

  it('peso ajustável', () => {
    const h = { 'user-agent': 'python-requests/2.31.0' };
    const r = scorePhase1(normalize(h), ctxFor(h), { ua_automation: 10 });
    expect(r.signals.ua_automation).toBe(10);
  });

  it('score limitado a 100', () => {
    const h = { 'user-agent': 'HeadlessChrome/120 curl/8' };
    const r = scorePhase1(normalize(h), ctxFor(h, 16509));
    expect(r.score).toBe(100);
  });
});

describe('score fase 2 (beacon)', () => {
  const c = normalize(BROWSER_HEADERS);
  const p1 = scorePhase1(c, ctxFor(BROWSER_HEADERS, 16509));

  it('promove com webdriver e falha de GPU', () => {
    const r = applyProbe(p1, c, { webdriver: true, canvasOk: false, webglOk: false }, {});
    expect(r.phase).toBe(2);
    expect(r.score).toBeGreaterThan(p1.score);
    expect(r.signals.webdriver).toBe(60);
    expect(r.signals.gpu_fail).toBe(25);
  });

  it('rebaixa com interação humana e sub-recursos', () => {
    const r = applyProbe(p1, c, { interacted: true, subresources: true }, {});
    expect(r.score).toBe(0);
  });

  it('ausência de interação e de sub-recursos promove', () => {
    const r = applyProbe(p1, c, { interacted: false, subresources: false }, {});
    expect(r.score).toBe(30 + 20 + 15);
  });

  it('timezone e idioma divergentes', () => {
    const r = applyProbe(p1, c, { tz: 'Asia/Tokyo', lang: 'ja-JP' }, { ipTimezone: 'America/Sao_Paulo' });
    expect(r.signals.tz_mismatch).toBe(15);
    expect(r.signals.lang_mismatch).toBe(10);
  });
});
