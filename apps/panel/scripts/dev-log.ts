// Gera tráfego sintético de exemplo (decisões e beacons) para ver o painel com dados.
// Só desenvolvimento. Uso: DATABASE_URL=... npm run dev:log -w apps/panel
import { buildConfig, fromPg, ingest, type PgPoolLike } from '@desvio/db';
import { decide, MemoryLedger, parseBeacon, type EdgeLogRow, type RequestInput } from '@desvio/core';
import pkg from 'pg';

const url = process.env['DATABASE_URL'];
if (!url || process.env['NODE_ENV'] === 'production') {
  console.error('Defina DATABASE_URL (e não rode em produção).');
  process.exit(1);
}
const pool = new pkg.Pool({ connectionString: url });
const q = fromPg(pool as unknown as PgPoolLike);

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const BOTS = ['Mozilla/5.0 (compatible; GPTBot/1.1)', 'python-requests/2.31.0', 'facebookexternalhit/1.1', 'Mozilla/5.0 (compatible; ClaudeBot/1.0)'];
const HOSTS = ['meusite.com.br', 'meusite.com.br', 'clone-oferta.xyz', 'oferta-copia.shop', 'clone-oferta.xyz'];
const rnd = (n: number) => Math.floor(Math.random() * n);
const pick = <T,>(a: readonly T[]): T => a[rnd(a.length)] as T;

const base = await buildConfig(q);
const cfg = { ...base, version: 'synthetic-60', allocation: { ...base.allocation, globalPct: 60 } }; // só para gerar exemplos
// O replay do painel busca o snapshot pela versão gravada no log: registra o da config sintética
// (inativo; nunca vai ao edge) para as linhas de exemplo serem reproduzíveis.
await q.query(`insert into config_snapshots (version, body) values ($1, $2::jsonb) on conflict (version) do nothing`, [cfg.version, JSON.stringify(cfg)]);
const ledger = new MemoryLedger();
const now = Date.now();
const rows: EdgeLogRow[] = [];

for (let i = 0; i < 420; i++) {
  const ts = now - rnd(21 * 3_600_000) - rnd(60_000);
  const bot = Math.random() < 0.12;
  const ua = bot ? pick(BOTS) : Math.random() < 0.5 ? CHROME : IPHONE;
  const visitor = rnd(60);
  const headers: Record<string, string> = bot
    ? { 'user-agent': ua }
    : { 'user-agent': ua, accept: 'text/html', 'accept-language': 'pt-BR,pt;q=0.9', 'accept-encoding': 'gzip, br', 'sec-fetch-mode': 'navigate' };
  const input: RequestInput = {
    requestId: `syn${i.toString(36)}${ts.toString(36)}`,
    ts,
    host: pick(HOSTS),
    ip: `203.0.${113 + (visitor % 3)}.${10 + visitor}`,
    asn: bot ? 16509 : 64500 + (visitor % 5),
    country: pick(['BR', 'BR', 'BR', 'US', 'PT']),
    path: `/lp?utm_source=fb&utm_campaign=c${visitor % 4}&fbclid=F${visitor}`,
    headers,
  };
  const record = await decide(input, cfg, ledger);
  const blocked = record.policy.action === 'block';
  const redirected = !blocked && record.decision === 'ENCAMINHAR';
  rows.push({ kind: 'decision', input, record, action: blocked ? 'blocked' : redirected ? 'redirected' : 'served', status: blocked ? 403 : redirected ? 302 : 200 });
}

for (let i = 0; i < 40; i++) {
  const host = pick(['clone-oferta.xyz', 'oferta-copia.shop', 'terceiro-site.net']);
  const stale = Math.random() < 0.2;
  const body = { v: stale ? 2 : 3, host, b: rnd(100), d: rnd(2), r: rnd(2), tz: 'America/Sao_Paulo', sw: 390, rc: `rc_dev${i.toString(36)}x${rnd(9999).toString(36)}`, atr: `utm_source=fb&utm_campaign=c${i % 4}` };
  const p = parseBeacon(JSON.stringify(body), { minVersion: 1, currentVersion: 3, ownHosts: cfg.ownHosts });
  rows.push({
    kind: 'beacon', ts: now - rnd(20 * 3_600_000), requestId: `devb${i}-${now.toString(36)}`, fp: `fpdev${rnd(25)}`, country: 'BR', asn: 64500,
    ok: p.ok, reason: p.ok ? null : p.reason, beacon: p.ok ? p.beacon : null, consistent: p.ok ? true : null, configVersion: cfg.version,
  });
}

const r = await ingest(q, rows);
console.log(`ingeridos: ${r.decisions} decisões, ${r.beacons} beacons`);
await pool.end();
