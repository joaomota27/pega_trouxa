// Teste ponta a ponta do edge no runtime REAL do Cloudflare (workerd, via `wrangler dev`).
// Sobe: mock do Upstash REST (só SET NX EX / INCR / EXPIRE NX), uma origem falsa e um receptor de ingestão.
// Semeia o KV local, dispara requisições HTTP de verdade e confere respostas e a entrega dos logs.
// Uso: npm run e2e -w apps/edge        (precisa de `npm run build` antes; o script roda o build)
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import zlib from 'node:zlib';
import { join } from 'node:path';

const PORT = 18787;
const UPSTASH = 18788;
const ORIGIN = 18789;
const INGEST = 18790;
const TOKEN = 'e2e-token-'.padEnd(40, 'x');
const REAL_INGEST = process.env.E2E_INGEST_URL; // opcional: entrega ao painel real em vez do receptor falso
const INGEST_TOKEN = process.env.E2E_INGEST_TOKEN ?? 'e2e-ingest-'.padEnd(40, 'y');

// ── mock do Upstash REST ────────────────────────────────────────────────────────────────────
const kv = new Map(); // key -> { v, exp }
const now = () => Date.now();
const live = (k) => {
  const e = kv.get(k);
  if (e && e.exp !== null && e.exp <= now()) kv.delete(k);
  return kv.get(k);
};
function run(cmd) {
  const [op, key, ...rest] = cmd;
  if (op === 'SET') {
    const nx = rest.includes('NX');
    const ex = rest.includes('EX') ? Number(rest[rest.indexOf('EX') + 1]) : null;
    if (nx && live(key)) return null;
    kv.set(key, { v: String(rest[0]), exp: ex ? now() + ex * 1000 : null });
    return 'OK';
  }
  if (op === 'INCR') {
    const e = live(key);
    const n = (e ? Number(e.v) : 0) + 1;
    kv.set(key, { v: String(n), exp: e ? e.exp : null });
    return n;
  }
  if (op === 'EXPIRE') {
    const e = live(key);
    if (!e) return 0;
    if (rest.includes('NX') && e.exp !== null) return 0;
    e.exp = now() + Number(rest[0]) * 1000;
    return 1;
  }
  throw new Error(`comando não suportado pelo mock: ${op}`);
}
const readBody = (req) => new Promise((res) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => res(s)); });

const upstash = http.createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401).end(); return; }
  const cmds = JSON.parse(await readBody(req));
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(cmds.map((c) => ({ result: run(c) }))));
});
const originSeen = []; // URLs que a origem recebeu (para provar o que o edge pede e o que NÃO vaza)
const origin = http.createServer((req, res) => {
  originSeen.push(req.url);
  const u = new URL(req.url, 'http://o');
  if (u.searchParams.get('dv') === 'r') {
    // variante: /red-sem-variante simula origem que não implementa; o resto devolve a página reduzida
    if (u.pathname === '/red-sem-variante') { res.writeHead(404, { 'content-type': 'text/html' }).end('nao tem'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<html><body>VARIANTE ${u.pathname}</body></html>`);
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=600', etag: '"abc"' });
  res.end(`<html><body>PAGINA ${req.url}</body></html>`);
});
const batches = [];
const ingest = http.createServer(async (req, res) => {
  const body = JSON.parse(await readBody(req));
  batches.push({ auth: req.headers.authorization, rows: body.rows });
  res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
});
await Promise.all([[upstash, UPSTASH], [origin, ORIGIN], [ingest, INGEST]].map(([s, p]) => new Promise((r) => s.listen(p, '127.0.0.1', r))));

// ── cliente: http cru, para poder definir o Host ────────────────────────────────────────────
function call(method, path, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        // O runtime do Cloudflare comprime HTML quando o cliente aceita; produção faz o mesmo.
        let buf = Buffer.concat(chunks);
        const enc = res.headers['content-encoding'];
        if (enc === 'gzip') buf = zlib.gunzipSync(buf);
        else if (enc === 'br') buf = zlib.brotliDecompressSync(buf);
        resolve({ status: res.statusCode, headers: res.headers, body: buf.toString('utf8') });
      });
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const browser = (host, ip, extra = {}) => ({
  host, 'cf-connecting-ip': ip, 'user-agent': CHROME, accept: 'text/html', 'accept-language': 'pt-BR,pt;q=0.9',
  'accept-encoding': 'gzip', 'sec-fetch-mode': 'navigate', 'sec-ch-ua': '"Chromium";v="124", "Google Chrome";v="124"',
  'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"Windows"', ...extra,
});

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FALHA'} ${name}${ok ? '' : `  → ${detail}`}`);
  if (!ok) failures++;
};

const dir = mkdtempSync(join(tmpdir(), 'desvio-e2e-'));
let wr;
try {
  execFileSync('npm', ['run', 'build'], { stdio: 'ignore' });
  const cfg = {
    version: 'e2e', ownHosts: ['meusite.com.br', 'rec.example'], recoveryUrl: 'https://rec.example/lp',
    allocation: { paused: false, globalPct: 100, epoch: 1, hourlyCap: 1000, ttlSec: 86400 },
    aiPolicy: 'block', rateLimitAt: 70, rateLimitPerMin: 3, snippetMinVersion: 1, snippetCurrentVersion: 3, snippetPct: 0,
    // regra ativa: COMPLETA em /sem-redirect (vence a alocação de 100%) e isenta o rate limit
    variant: { param: 'dv', value: 'r' },
    rules: [{ id: 'e2e-sem-redirect', name: 'sem redirect', action: 'COMPLETA', condition: { field: 'path', op: 'contains', value: '/sem-redirect' } },
            { id: 'e2e-reduzida', name: 'variante', action: 'REDUZIDA', condition: { field: 'path', op: 'contains', value: '/red' } },
            { id: 'e2e-quebrada', name: 'campo de saída', action: 'ENCAMINHAR', condition: { field: 'decision', op: 'eq', value: 'COMPLETA' } }],
  };
  writeFileSync(join(dir, 'cfg.json'), JSON.stringify(cfg));
  const state = join(dir, 'state');
  execFileSync('npx', ['wrangler', 'kv', 'key', 'put', '--local', '--binding', 'CONFIG', '--persist-to', state, 'config', '--path', join(dir, 'cfg.json')], { stdio: 'ignore' });

  wr = spawn('npx', ['wrangler', 'dev', '--local', '--port', String(PORT), '--inspector-port', '19339', '--persist-to', state,
    '--var', `UPSTASH_REDIS_REST_URL:http://127.0.0.1:${UPSTASH}`, '--var', `UPSTASH_REDIS_REST_TOKEN:${TOKEN}`,
    '--var', `ORIGIN_URL:http://127.0.0.1:${ORIGIN}`, '--var', `INGEST_URL:${REAL_INGEST ?? `http://127.0.0.1:${INGEST}/`}`, '--var', `INGEST_TOKEN:${INGEST_TOKEN}`],
  { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = '';
  wr.stdout.on('data', (d) => (log += d));
  wr.stderr.on('data', (d) => (log += d));

  const t0 = Date.now();
  for (;;) {
    if (/Ready on/.test(log)) break;
    if (Date.now() - t0 > 60_000) throw new Error(`wrangler dev não ficou pronto:\n${log.slice(-800)}`);
    await new Promise((r) => setTimeout(r, 300));
  }

  // 1) domínio próprio: serve a origem, HTML nunca cacheado
  let r = await call('GET', '/p?x=1', browser('meusite.com.br', '198.51.100.7'));
  check('domínio próprio: 200 com a página da origem', r.status === 200 && r.body.includes('PAGINA /p?x=1'), `${r.status} ${r.body}`);
  check('HTML proxied: cache-control no-store e sem etag', r.headers['cache-control'] === 'no-store' && !r.headers.etag, JSON.stringify(r.headers));

  // 2) clone: 1º hit completo, 2º hit encaminhado com atribuição
  const q = '/lp?utm_source=fb&utm_campaign=c1&fbclid=F1&gclid=G1&ttclid=T1&lixo=1';
  r = await call('GET', q, browser('clone.example', '203.0.113.20'));
  check('clone, 1º hit: 200 (nunca redireciona)', r.status === 200, String(r.status));
  r = await call('GET', q, browser('clone.example', '203.0.113.20'));
  const loc = r.headers.location ?? '';
  check('clone, 2º hit: 302', r.status === 302, String(r.status));
  const u = loc ? new URL(loc) : null;
  check('302 vai para o destino de recuperação', u?.origin === 'https://rec.example' && u?.pathname === '/lp', loc);
  check('302 leva as cinco atribuições na ordem, o contador dvr=1 e rcid no fim, sem lixo',
    u !== null && [...u.searchParams.keys()].join() === 'utm_source,utm_campaign,fbclid,gclid,ttclid,dvr,rcid' && u.searchParams.get('dvr') === '1' && /^rc_/.test(u.searchParams.get('rcid') ?? ''), loc);
  check('302 sem header próprio do serviço', Object.keys(r.headers).filter((h) => h.startsWith('x-')).length === 0, JSON.stringify(r.headers));

  // 2b) regras do snapshot: só no retorno, só em clone; a regra malformada é descartada sem derrubar a config
  const sr = [];
  for (let i = 0; i < 3; i++) sr.push((await call('GET', '/sem-redirect?utm_source=fb', browser('clone.example', '192.0.2.50'))).status);
  check('regra COMPLETA em clone: 1º, 2º e 3º hit sempre 200 mesmo a 100% de alocação', sr.join() === '200,200,200', sr.join());
  r = await call('GET', '/sem-redirect?rcid=rc_lx3k9z1a2b', browser('rec.example', '203.0.113.60'));
  check('chegada no host de recuperação com regra que casa o path: 200 (regra vale em own, COMPLETA)', r.status === 200, String(r.status));

  // 2c) variante REDUZIDA: só no retorno, pedida à origem por query, com fallback honesto
  const red = [];
  for (let i = 0; i < 3; i++) red.push((await call('GET', '/red?x=1', browser('clone.example', '192.0.3.70'))).body);
  check('REDUZIDA: 1º hit completo, retornos recebem a variante da origem',
    red[0].includes('PAGINA /red') && red[1].includes('VARIANTE /red') && red[2].includes('VARIANTE /red'), red.join(' | '));
  check('a origem recebeu ?dv=r só nos retornos e a query do visitante seguiu', originSeen.filter((u) => u.startsWith('/red?') && u.includes('dv=r')).length === 2 && originSeen.some((u) => u.includes('x=1&dv=r') || u.includes('dv=r&x=1')), originSeen.join(' '));
  const fk = await call('GET', '/outra?dv=r', browser('meusite.com.br', '192.0.3.71'));
  check('visitante que forja ?dv=r no domínio próprio sem regra que case recebe a página completa', fk.body.includes('PAGINA') && !fk.body.includes('VARIANTE'), fk.body);
  check('o parâmetro forjado não chega à origem (a origem recebe /outra sem dv)', originSeen.includes('/outra'), originSeen.join(' '));
  const own1 = await call('GET', '/red?x=2', browser('meusite.com.br', '192.0.3.74'));
  check('REDUZIDA vale no domínio próprio já no 1º hit (regra por path)', own1.body.includes('VARIANTE /red'), own1.body);
  const crawler = [];
  for (let i = 0; i < 3; i++) crawler.push((await call('GET', '/red', browser('clone.example', '192.0.3.72', { 'user-agent': 'facebookexternalhit/1.1' }))).body);
  check('facebookexternalhit nunca recebe a variante (3 vezes)', crawler.every((b) => b.includes('PAGINA')), crawler.join(' | '));
  const semVar = [];
  for (let i = 0; i < 2; i++) semVar.push((await call('GET', '/red-sem-variante', browser('clone.example', '192.0.3.73'))).body);
  check('origem sem variante (404): o retorno recebe a página completa', semVar[1].includes('PAGINA /red-sem-variante'), semVar.join(' | '));

  // 3) crawler de IA: 403; plataforma de anúncio: sempre completa
  r = await call('GET', '/', browser('meusite.com.br', '198.51.100.8', { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1; +https://openai.com/gptbot)' }));
  check('GPTBot: 403', r.status === 403, String(r.status));
  const fb = [];
  for (let i = 0; i < 3; i++) fb.push((await call('GET', q, browser('clone.example', '203.0.113.30', { 'user-agent': 'facebookexternalhit/1.1' }))).status);
  check('facebookexternalhit no clone, 3 vezes: sempre 200', fb.every((s) => s === 200), fb.join());

  // 4) rate limit (3/min) para automação com score alto
  const rl = [];
  for (let i = 0; i < 5; i++) rl.push((await call('GET', '/', { host: 'meusite.com.br', 'cf-connecting-ip': '198.51.100.9', 'user-agent': 'python-requests/2.31.0' })).status);
  check('python-requests no domínio próprio: nunca 429', rl.join() === '200,200,200,200,200', rl.join());
  const rc = [];
  for (let i = 0; i < 5; i++) rc.push((await call('GET', '/', { host: 'clone.example', 'cf-connecting-ip': '198.51.100.19', 'user-agent': 'python-requests/2.31.0' })).status);
  check('python-requests no clone: 200, 302, 302 e depois 429 (limite continua valendo fora do próprio site)', rc.join() === '200,302,302,429,429', rc.join());

  // 5) /o é terminal: sempre 204, sem corpo
  const body = JSON.stringify({ v: 3, host: 'clone.example', b: 10, d: 1, r: 0, tz: 'America/Sao_Paulo', sw: 390, rc: 'rc_lx3k9z1a2b', atr: 'utm_source=fb' });
  r = await call('POST', '/o', { host: 'edge.example', 'content-type': 'text/plain;charset=UTF-8', 'cf-connecting-ip': '203.0.113.40', 'user-agent': CHROME }, body);
  check('POST /o válido: 204 sem corpo', r.status === 204 && r.body === '', `${r.status} ${r.body}`);
  r = await call('POST', '/o', { host: 'edge.example', 'cf-connecting-ip': '203.0.113.40', 'user-agent': CHROME }, 'lixo');
  check('POST /o inválido: também 204', r.status === 204, String(r.status));

  // 6) o consumidor da fila entrega os logs (lote fecha em até ~5 s)
  if (REAL_INGEST) {
    console.log('ingestão REAL: aguardando o consumidor entregar ao painel (confira o banco)…');
    await new Promise((r2) => setTimeout(r2, 12_000));
  } else {
  const t1 = Date.now();
  while (batches.reduce((n, b) => n + b.rows.length, 0) < 30 && Date.now() - t1 < 25_000) await new Promise((r2) => setTimeout(r2, 500));
  const rows = batches.flatMap((b) => b.rows);
  check('consumidor entregou lotes com o Bearer certo', batches.length > 0 && batches.every((b) => b.auth === `Bearer ${INGEST_TOKEN}`), `${batches.length} lotes`);
  check('logs chegaram: decisões e beacons', rows.some((x) => x.kind === 'decision') && rows.some((x) => x.kind === 'beacon'), `${rows.length} linhas`);
  const redirected = rows.find((x) => x.kind === 'decision' && x.action === 'redirected');
  check('linha do 302 traz rcid, location e inputHash', Boolean(redirected?.record.rcid && redirected.record.location && /^[0-9a-f]{64}$/.test(redirected.record.inputHash)), JSON.stringify(redirected?.record));
  check('o log não vaza cookie nem autorização', !JSON.stringify(rows).match(/cookie|authorization/i));
  const arrivals = rows.filter((x) => x.kind === 'decision' && x.record.host === 'rec.example');
  check('chegada com rcid: UMA linha no log, regra aplicada, rcid adotado, location nula',
    arrivals.length === 1 && arrivals[0].record.reason === 'rule' && arrivals[0].record.rcid === 'rc_lx3k9z1a2b' && arrivals[0].record.location === null, JSON.stringify(arrivals.map((x) => x.record)));
  const ruled = rows.filter((x) => x.kind === 'decision' && x.record.reason === 'rule' && x.record.obs.ruleId === 'e2e-sem-redirect');
  check('retornos de /sem-redirect registrados com reason=rule e obs.ruleId', ruled.length === 3 && ruled.every((x) => x.record.obs.ruleId === 'e2e-sem-redirect' && x.action === 'served'), JSON.stringify(ruled.map((x) => x.record.obs)));
  const reducedRows = rows.filter((x) => x.kind === 'decision' && x.record.decision === 'REDUZIDA');
  check('log: REDUZIDA com ação reduced (variante) e served (origem sem variante), sem location nem rcid',
    reducedRows.some((x) => x.action === 'reduced') && reducedRows.some((x) => x.action === 'served') && reducedRows.every((x) => x.record.location === null && x.record.rcid === null && x.record.obs.ruleId === 'e2e-reduzida'),
    JSON.stringify(reducedRows.map((x) => [x.action, x.record.obs])));
  const blocked = rows.find((x) => x.kind === 'decision' && x.action === 'blocked');
  check('linha do GPTBot registrada como bloqueada', blocked?.status === 403 && blocked.record.policy.action === 'block', JSON.stringify(blocked?.record?.policy));
  const bc = rows.find((x) => x.kind === 'beacon' && x.ok);
  check('beacon aceito traz rc e host', bc?.beacon?.rc === 'rc_lx3k9z1a2b' && bc.beacon.host === 'clone.example', JSON.stringify(bc));
  }
} catch (e) {
  failures++;
  console.error('E2E ABORTADO:', e instanceof Error ? e.message : e);
} finally {
  if (wr?.pid) { try { process.kill(-wr.pid, 'SIGKILL'); } catch { /* já saiu */ } }
  for (const s of [upstash, origin, ingest]) s.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failures === 0 ? '\nE2E OK' : `\nE2E FALHOU (${failures})`);
process.exit(failures === 0 ? 0 : 1);
