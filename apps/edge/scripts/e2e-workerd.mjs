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
  res.writeHead(200, { 'content-type': 'application/json' });
  // Dois formatos do Upstash REST: pipeline (POST / com lista de comandos) e por caminho (/SET/chave/valor/...).
  if (req.method === 'POST') {
    const cmds = JSON.parse(await readBody(req));
    res.end(JSON.stringify(cmds.map((c) => ({ result: run(c) }))));
    return;
  }
  const cmd = new URL(req.url, 'http://u').pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  res.end(JSON.stringify({ result: run(cmd) }));
});
const originSeen = []; // URLs que a origem recebeu (para provar o que o edge pede e o que NÃO vaza)
const origin = http.createServer((req, res) => {
  originSeen.push(req.url);
  const u = new URL(req.url, 'http://o');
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
    aiPolicy: 'block', rateLimitAt: 70, rateLimitPerMin: 3, snippetMinVersion: 1, snippetCurrentVersion: 3,
    // regra ativa: COMPLETA em /sem-redirect (vence a alocação de 100%) e isenta o rate limit
    // página segura: seguro.example é host SAFE (nunca próprio); meusite e clone.example apontam para ela
    safeHosts: ['seguro.example'],
    safePages: { 'meusite.com.br': 'https://seguro.example/oferta', 'rec.example': 'https://seguro.example/oferta' }, // clone.example (cópia) usa a do site de recuperação
    // com estes pesos python-requests marca 70 (rate limit, abaixo de SAFE_SCORE 85); 100 iria para a página segura
    weights: { hints_inconsistent: 0, headers_minimal: 0, lang_missing: 0, hints_missing: 0 },
    // sem ASN de datacenter: no wrangler local o request.cf pode variar entre máquinas e somar 30 ao score
    datacenterAsns: [],
    rules: [{ id: 'e2e-sem-redirect', name: 'sem redirect', action: 'COMPLETA', condition: { field: 'path', op: 'contains', value: '/sem-redirect' } },
            { id: 'e2e-reduzida', name: 'segura', action: 'REDUZIDA', condition: { field: 'path', op: 'contains', value: '/red' } },
            { id: 'e2e-quebrada', name: 'campo de saída', action: 'ENCAMINHAR', condition: { field: 'decision', op: 'eq', value: 'COMPLETA' } }],
  };
  writeFileSync(join(dir, 'cfg.json'), JSON.stringify(cfg));
  const state = join(dir, 'state');
  execFileSync('npx', ['wrangler', 'kv', 'key', 'put', '--local', '--binding', 'CONFIG', '--persist-to', state, 'config', '--path', join(dir, 'cfg.json')], { stdio: 'ignore' });

  // Campanhas do cloaker (chave c:<slug>), a mesma forma que o painel publica.
  const CAMP_ID = '11111111-1111-4111-8111-111111111111';
  const PAUSED_ID = '22222222-2222-4222-8222-222222222222';
  const campBase = {
    accountId: '33333333-3333-4333-8333-333333333333', version: 'v1', shadow: false, challenge: false, splitPct: 0,
    blockedIps: [], blockedAsns: [], blockedUas: [],
    filters: {
      countries: { mode: 'allow', list: [] }, languages: { mode: 'allow', list: [] }, device: 'any',
      blockVpn: false, blockEmulated: true, blockSpyTools: true, blockReferer: true, blockBots: true,
    },
    cloneGuard: { mode: 'redirect', target: 'safe', pct: 100, firstHit: false, hourlyCap: 50, paused: false },
    cloneSecret: 'segredo-e2e-de-teste',
  };
  const campActive = {
    ...campBase, id: CAMP_ID, slug: 'e2e-oferta', status: 'active',
    offerUrl: 'https://oferta.example/venda', safeUrl: 'https://seguro.example/artigo', safeFallback: null,
  };
  const campPaused = {
    ...campBase, id: PAUSED_ID, slug: 'e2e-pausada', status: 'paused', cloneGuard: { ...campBase.cloneGuard, mode: 'off' },
    offerUrl: 'https://oferta.example/venda', safeUrl: 'https://seguro.example/artigo', safeFallback: null,
  };
  for (const c of [campActive, campPaused]) {
    writeFileSync(join(dir, `${c.slug}.json`), JSON.stringify(c));
    execFileSync('npx', ['wrangler', 'kv', 'key', 'put', '--local', '--binding', 'CONFIG', '--persist-to', state, `c:${c.slug}`, '--path', join(dir, `${c.slug}.json`)], { stdio: 'ignore' });
  }

  wr = spawn('npx', ['wrangler', 'dev', '--local', '--port', String(PORT), '--inspector-port', '19339', '--persist-to', state,
    '--var', `UPSTASH_REDIS_REST_URL:http://127.0.0.1:${UPSTASH}`, '--var', `UPSTASH_REDIS_REST_TOKEN:${TOKEN}`,
    '--var', `ORIGIN_URL:http://127.0.0.1:${ORIGIN}`, '--var', `INGEST_URL:${REAL_INGEST ?? `http://127.0.0.1:${INGEST}/`}`, '--var', `INGEST_TOKEN:${INGEST_TOKEN}`,
    '--var', 'FALLBACK_URL:https://fallback.example/'],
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

  // 2c) REDUZIDA = página segura: 302 para safe_url, sem buscar nem re-servir a página
  const SEG = 'https://seguro.example/oferta';
  const red = [];
  for (let i = 0; i < 3; i++) red.push(await call('GET', '/red?x=1', browser('clone.example', '192.0.3.70')));
  check('REDUZIDA: 1º hit de humano completo, retornos recebem 302 para a safe_url',
    red[0].body.includes('PAGINA /red') && red[1].status === 302 && red[2].status === 302 && red[1].headers.location === SEG, JSON.stringify(red.map((x) => [x.status, x.headers.location])));
  check('a origem só viu o 1º hit: o edge não pede nem re-serve a página segura', originSeen.filter((u) => u.startsWith('/red?')).length === 1, originSeen.join(' '));
  const fk = await call('GET', '/outra?__v=1&dvr=1&a=1', browser('meusite.com.br', '192.0.3.71'));
  check('__v e dvr não chegam à origem: a origem recebe /outra?a=1', fk.body.includes('PAGINA') && originSeen.includes('/outra?a=1'), originSeen.join(' '));
  const own1 = await call('GET', '/red?x=2', browser('meusite.com.br', '192.0.3.74'));
  check('REDUZIDA vale no domínio próprio já no 1º hit: 302 para a página segura', own1.status === 302 && own1.headers.location === SEG, JSON.stringify([own1.status, own1.headers.location]));
  const crawler = [];
  for (let i = 0; i < 3; i++) crawler.push(await call('GET', '/red', browser('clone.example', '192.0.3.72', { 'user-agent': 'facebookexternalhit/1.1' })));
  check('facebookexternalhit NUNCA vai para a página segura (3 vezes: sempre 200 com a página completa)', crawler.every((x) => x.status === 200 && x.body.includes('PAGINA')), crawler.map((x) => x.status).join());
  const seguro = await call('GET', '/oferta', browser('seguro.example', '192.0.3.75'));
  check('host safe serve a página do host e não decide nada (200, sem redirecionar)', seguro.status === 200 && seguro.body.includes('PAGINA /oferta'), JSON.stringify([seguro.status, seguro.body]));

  // 3) crawler de IA: página segura (nunca 403); plataforma de anúncio: sempre completa
  r = await call('GET', '/', browser('meusite.com.br', '198.51.100.8', { 'user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.1; +https://openai.com/gptbot)' }));
  check('GPTBot: 302 para a página segura, nunca 403', r.status === 302 && r.headers.location === SEG, JSON.stringify([r.status, r.headers.location]));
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

  // 4b) cloaker: link /go/:slug decide oferta x página segura e guard de clone (/g)
  r = await call('GET', '/go/e2e-oferta?utm_source=fb&gclid=G9', browser('meusite.com.br', '198.51.100.31'));
  {
    const u = r.headers.location ? new URL(r.headers.location) : null;
    check('cloaker /go: cliente recebe 302 para a página de oferta com atribuição e rcid',
      r.status === 302 && u?.origin === 'https://oferta.example' && u?.pathname === '/venda' && u.searchParams.get('utm_source') === 'fb' &&
        u.searchParams.get('gclid') === 'G9' && /^rc_/.test(u.searchParams.get('rcid') ?? '') && u.searchParams.get('dvr') === '1' && r.headers['x-cloak'] === 'default',
      `${r.status} ${r.headers.location} ${r.headers['x-cloak']}`);
    check('cloaker /go: resposta não é cacheável (sem servir a oferta ao revisor)',
      String(r.headers['cache-control'] ?? '').includes('no-store') || String(r.headers['cache-control'] ?? '').includes('private') || String(r.headers['cache-control'] ?? '').includes('max-age=0'),
      String(r.headers['cache-control']));
  }
  const isSafeTarget = (res) => {
    const u = res.headers.location ? new URL(res.headers.location) : null;
    return u?.origin === 'https://seguro.example' && u?.pathname === '/artigo';
  };
  r = await call('GET', '/go/e2e-oferta', browser('meusite.com.br', '198.51.100.32', { 'user-agent': 'facebookexternalhit/1.1' }));
  check('cloaker /go: revisor recebe 302 para a página segura',
    r.status === 302 && isSafeTarget(r) && r.headers['x-cloak'] === 'reviewer_ua',
    `${r.status} ${r.headers.location} ${r.headers['x-cloak']}`);
  r = await call('GET', '/go/e2e-oferta', browser('meusite.com.br', '198.51.100.33', { referer: 'https://bigspy.com/ads/1' }));
  check('cloaker /go: spy tool pelo referer recebe a página segura',
    r.status === 302 && isSafeTarget(r) && r.headers['x-cloak'] === 'spy_referer',
    `${r.status} ${r.headers.location} ${r.headers['x-cloak']}`);
  r = await call('GET', '/go/e2e-pausada', browser('meusite.com.br', '198.51.100.34'));
  check('cloaker /go: campanha pausada manda todos para a página segura',
    r.status === 302 && isSafeTarget(r) && r.headers['x-cloak'] === 'campaign_paused',
    `${r.status} ${r.headers.location} ${r.headers['x-cloak']}`);
  r = await call('GET', '/go/nao-existe', browser('meusite.com.br', '198.51.100.35'));
  check('cloaker /go: campanha inexistente cai no destino de reserva (nunca 404)',
    r.status === 302 && r.headers.location === 'https://fallback.example/', `${r.status} ${r.headers.location}`);

  // Guard de clone: 1º aviso só registra, segundo do mesmo visitante no mesmo clone recebe o destino
  const gbody = JSON.stringify({ v: 1, c: 'e2e-oferta', host: 'copia.example', q: '?utm_source=fb', dvr: 0, first: 1 });
  const g1 = await call('POST', '/g', browser('edge.example', '198.51.100.36', { 'content-type': 'application/json' }), gbody);
  const g2 = await call('POST', '/g', browser('edge.example', '198.51.100.37', { 'content-type': 'application/json' }), gbody);
  check('guard /g: 1º acesso não redireciona (só avisa)', g1.status === 200 && JSON.parse(g1.body).go === null, `${g1.status} ${g1.body}`);
  {
    const go = g2.status === 200 ? JSON.parse(g2.body).go : null;
    const u = go ? new URL(go) : null;
    check('guard /g: retorno do mesmo visitante recebe o destino (página segura + atribuição + dvr=1)',
      u?.origin === 'https://seguro.example' && u?.pathname === '/artigo' && u.searchParams.get('utm_source') === 'fb' && u.searchParams.get('dvr') === '1',
      `${g2.status} ${g2.body}`);
  }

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
  const allRows = () => batches.flatMap((b) => b.rows);
  while ((allRows().filter((x) => x.kind === 'click').length < 6 || allRows().length < 36) && Date.now() - t1 < 25_000) await new Promise((r2) => setTimeout(r2, 500));
  const rows = allRows();
  check('consumidor entregou lotes com o Bearer certo', batches.length > 0 && batches.every((b) => b.auth === `Bearer ${INGEST_TOKEN}`), `${batches.length} lotes`);
  check('logs chegaram: decisões, beacons e cliques', rows.some((x) => x.kind === 'decision') && rows.some((x) => x.kind === 'beacon') && rows.some((x) => x.kind === 'click'), `${rows.length} linhas`);
  const clicks = rows.filter((x) => x.kind === 'click');
  check('cliques do /go registrados: oferta, revisor, spy, pausada e fallback',
    clicks.some((x) => x.campaignId === CAMP_ID && x.delivered === 'offer' && x.code === 'default') &&
      clicks.some((x) => x.campaignId === CAMP_ID && x.delivered === 'safe' && x.code === 'reviewer_ua') &&
      clicks.some((x) => x.campaignId === CAMP_ID && x.delivered === 'safe' && x.code === 'spy_referer') &&
      clicks.some((x) => x.campaignId === PAUSED_ID && x.delivered === 'safe' && x.code === 'campaign_paused'),
    JSON.stringify(clicks.map((x) => [x.campaignId, x.delivered, x.code])));
  check('cliques do guard de clone registrados (1º acesso parado, retorno redirecionado)',
    clicks.some((x) => x.campaignId === CAMP_ID && x.code === 'clone_first_hit_hold' && x.delivered === 'safe') &&
      clicks.some((x) => x.campaignId === CAMP_ID && x.code === 'clone_hit' && x.delivered === 'offer'),
    JSON.stringify(clicks.filter((x) => String(x.code).startsWith('clone_')).map((x) => [x.code, x.delivered])));
  const redirected = rows.find((x) => x.kind === 'decision' && x.action === 'redirected');
  check('linha do 302 traz rcid, location e inputHash', Boolean(redirected?.record.rcid && redirected.record.location && /^[0-9a-f]{64}$/.test(redirected.record.inputHash)), JSON.stringify(redirected?.record));
  check('o log não vaza cookie nem autorização', !JSON.stringify(rows).match(/cookie|authorization/i));
  const arrivals = rows.filter((x) => x.kind === 'decision' && x.record.host === 'rec.example');
  check('chegada com rcid: UMA linha no log, regra aplicada, rcid adotado, location nula',
    arrivals.length === 1 && arrivals[0].record.reason === 'rule' && arrivals[0].record.rcid === 'rc_lx3k9z1a2b' && arrivals[0].record.location === null, JSON.stringify(arrivals.map((x) => x.record)));
  const ruled = rows.filter((x) => x.kind === 'decision' && x.record.reason === 'rule' && x.record.obs.ruleId === 'e2e-sem-redirect');
  check('retornos de /sem-redirect registrados com reason=rule e obs.ruleId', ruled.length === 3 && ruled.every((x) => x.record.obs.ruleId === 'e2e-sem-redirect' && x.action === 'served'), JSON.stringify(ruled.map((x) => x.record.obs)));
  const reducedRows = rows.filter((x) => x.kind === 'decision' && x.record.decision === 'REDUZIDA');
  check('log: REDUZIDA com ação reduced e status 302, location = safe_url, sem rcid',
    reducedRows.length >= 3 && reducedRows.every((x) => x.action === 'reduced' && x.status === 302 && x.record.location === 'https://seguro.example/oferta' && x.record.rcid === null),
    JSON.stringify(reducedRows.map((x) => [x.action, x.status, x.record.location, x.record.rcid])));
  const ia = rows.find((x) => x.kind === 'decision' && x.record.reason === 'ai_policy');
  check('linha do GPTBot registrada como página segura (nunca 403), política block preservada', ia?.action === 'reduced' && ia.status === 302 && ia.record.policy.action === 'block', JSON.stringify([ia?.action, ia?.status, ia?.record?.policy]));
  check('nenhuma linha de decisão para o host safe', !rows.some((x) => x.kind === 'decision' && x.record.host === 'seguro.example'), 'há decisão em seguro.example');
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
