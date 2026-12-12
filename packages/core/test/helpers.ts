import { defaultConfig, type DesvioConfig, type RequestInput } from '../src';

export const CHROME_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export const BROWSER_HEADERS: Record<string, string> = {
  'user-agent': CHROME_WIN,
  accept: 'text/html,application/xhtml+xml',
  'accept-language': 'pt-BR,pt;q=0.9',
  'accept-encoding': 'gzip, br',
  'sec-fetch-mode': 'navigate',
  'sec-ch-ua': '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
};

export function req(over: Partial<RequestInput> & { headers?: Record<string, string> } = {}): RequestInput {
  return {
    requestId: 'r1',
    ts: Date.UTC(2026, 11, 6, 12, 0, 0),
    host: 'clone.example',
    ip: '203.0.113.10',
    asn: 64500,
    path: '/?utm_source=fb',
    ...over,
    headers: { ...BROWSER_HEADERS, ...over.headers },
  };
}

export function cfg(over: Partial<DesvioConfig> = {}, pct = 100): DesvioConfig {
  const base = defaultConfig({ ownHosts: ['meusite.com.br', 'rec.example'], recoveryUrl: 'https://rec.example/' });
  return {
    ...base,
    ...over,
    allocation: { ...base.allocation, globalPct: pct, ...over.allocation },
  };
}
