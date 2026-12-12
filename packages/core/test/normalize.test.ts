import { describe, expect, it } from 'vitest';
import { normalize } from '../src';
import { BROWSER_HEADERS, CHROME_WIN } from './helpers';

describe('normalize', () => {
  it('Chrome real: hints consistentes', () => {
    const c = normalize(BROWSER_HEADERS);
    expect(c.family).toBe('chrome');
    expect(c.major).toBe(124);
    expect(c.platform).toBe('windows');
    expect(c.hintsExpected).toBe(true);
    expect(c.hintsConsistent).toBe(true);
    expect(c.automationUa).toBe(false);
    expect(c.lang).toBe('pt');
  });

  it('plataforma do hint diverge do UA', () => {
    const c = normalize({ ...BROWSER_HEADERS, 'sec-ch-ua-platform': '"macOS"' });
    expect(c.hintsConsistent).toBe(false);
  });

  it('mobile do hint diverge do UA', () => {
    const c = normalize({ ...BROWSER_HEADERS, 'sec-ch-ua-mobile': '?1' });
    expect(c.hintsConsistent).toBe(false);
  });

  it('Chrome moderno sem hints: esperado e ausente', () => {
    const { 'sec-ch-ua': _a, 'sec-ch-ua-mobile': _b, 'sec-ch-ua-platform': _c, ...h } = BROWSER_HEADERS;
    const c = normalize(h);
    expect(c.hintsExpected).toBe(true);
    expect(c.hints.present).toBe(false);
    expect(c.hintsConsistent).toBe(true);
  });

  it('Firefox enviando hints é inconsistente', () => {
    const c = normalize({
      ...BROWSER_HEADERS,
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0',
    });
    expect(c.family).toBe('firefox');
    expect(c.hintsExpected).toBe(false);
    expect(c.hintsConsistent).toBe(false);
  });

  it('UA de automação e headless', () => {
    expect(normalize({ 'user-agent': 'python-requests/2.31.0' }).automationUa).toBe(true);
    const h = normalize({ 'user-agent': CHROME_WIN.replace('Chrome/', 'HeadlessChrome/') });
    expect(h.headless).toBe(true);
    expect(h.automationUa).toBe(true);
  });

  it('iPhone: mobile e Safari', () => {
    const c = normalize({
      'user-agent':
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
    });
    expect(c.family).toBe('safari');
    expect(c.mobile).toBe(true);
    expect(c.platform).toBe('ios');
    expect(c.hintsExpected).toBe(false);
  });
});
