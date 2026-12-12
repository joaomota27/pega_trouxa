import {
  beaconConsistent,
  checkAllowlist,
  decide,
  isSafeHost,
  safePageFor,
  normalize,
  parseBeacon,
  PREVIEW_PARAM,
  REDIRECT_MARK,
  serverFingerprint,
  type DecisionRecord,
  type DesvioConfig,
  type RequestInput,
  type VariantConfig,
} from '@desvio/core';
import type { ConfigSource, Ctx, EnforcedAction, Ledger, LogSink } from './ports';
import type { Upstream } from './upstream';

export interface Deps {
  config: ConfigSource;
  ledger: Ledger;
  sink: LogSink;
  upstream: Upstream;
  now: () => number;
  newId: () => string;
  /** busca direta de uma URL (página alternativa). Padrão: fetch global. Injetável nos testes. */
  fetchUrl?: (url: string, init: RequestInit) => Promise<Response>;
  /** erro inesperado no pipeline (bug): o edge abre para a origem, mas o erro aparece aqui */
  onError?: (e: unknown) => void;
}

/** Só os headers que o pipeline lê: o suficiente para o replay, sem cookies/auth. */
const LOGGED_HEADERS = [
  'user-agent',
  'accept',
  'accept-language',
  'accept-encoding',
  'referer',
  'sec-fetch-mode',
  'sec-ch-ua',
  'sec-ch-ua-mobile',
  'sec-ch-ua-platform',
] as const;

interface CfProps {
  asn?: number;
  country?: string;
  timezone?: string;
}

function toInput(request: Request, url: URL, d: Deps): RequestInput {
  const cf = (request as unknown as { cf?: CfProps }).cf;
  const headers: Record<string, string> = {};
  for (const k of LOGGED_HEADERS) {
    const v = request.headers.get(k);
    if (v !== null) headers[k] = v;
  }
  const ip =
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    '0.0.0.0';
  const input: RequestInput = {
    requestId: request.headers.get('cf-ray') ?? d.newId(),
    ts: d.now(),
    host: url.hostname,
    ip,
    path: url.pathname + url.search,
    headers,
  };
  if (cf?.asn !== undefined) input.asn = cf.asn;
  if (cf?.country !== undefined) input.country = cf.country;
  if (cf?.timezone !== undefined) input.ipTimezone = cf.timezone;
  return input;
}

/**
 * HTML proxied nunca é cacheado por CDN/navegador: a decisão varia por visitante
 * e um HTML em cache serviria a página completa a quem deveria ser encaminhado.
 */
function noStoreHtml(res: Response): Response {
  if (!(res.headers.get('content-type') ?? '').toLowerCase().includes('text/html')) return res;
  const out = new Response(res.body, res);
  out.headers.set('cache-control', 'no-store');
  out.headers.delete('etag');
  out.headers.delete('last-modified');
  return out;
}

/** Requisição à origem com `?param=value` da variante (nunca header: nada identifica o serviço). */
function withVariant(request: Request, v: VariantConfig): Request {
  const u = new URL(request.url);
  u.searchParams.set(v.param, v.value);
  return new Request(u.toString(), request);
}

/**
 * Visitante que forja o parâmetro da variante na URL não ganha a variante: o parâmetro some antes da origem.
 * O contador de saltos (`dvr`) e a visão de teste (`__v`) também somem: são só do sistema, a origem nunca os vê.
 */
function withoutVariantParam(request: Request, v: VariantConfig | null): Request {
  const u = new URL(request.url);
  const has = (v !== null && u.searchParams.has(v.param)) || u.searchParams.has(REDIRECT_MARK) || u.searchParams.has(PREVIEW_PARAM);
  if (!has) return request;
  if (v) u.searchParams.delete(v.param);
  u.searchParams.delete(REDIRECT_MARK);
  u.searchParams.delete(PREVIEW_PARAM);
  return new Request(u.toString(), request);
}

/**
 * Busca a página alternativa direto na URL configurada. Não repassa cookies, Authorization nem nenhum header do
 * visitante. Vale só com 200 e HTML; qualquer outra coisa (ou erro) = indisponível e o visitante vê a completa.
 */
async function fetchDecoy(url: string, d: Deps): Promise<Response | null> {
  try {
    const res = await (d.fetchUrl ?? ((u, init) => fetch(u, init)))(url, { method: 'GET', headers: { accept: 'text/html' }, redirect: 'follow' });
    const html = (res.headers.get('content-type') ?? '').toLowerCase().includes('text/html');
    return res.status === 200 && html ? res : null;
  } catch {
    return null;
  }
}

/** A variante vale só se a origem respondeu 200 com HTML; qualquer outra coisa (ou erro) = indisponível. */
async function fetchVariant(request: Request, v: VariantConfig, d: Deps): Promise<Response | null> {
  try {
    const res = await d.upstream(withVariant(withoutVariantParam(request, v), v));
    const html = (res.headers.get('content-type') ?? '').toLowerCase().includes('text/html');
    return res.status === 200 && html ? res : null;
  } catch {
    return null;
  }
}

const noContent = (): Response => new Response(null, { status: 204 });

async function handleBeacon(request: Request, url: URL, cfg: DesvioConfig | null, d: Deps, ctx: Ctx) {
  // POST /o é terminal: fora do pipeline, sempre 204, nada vaza do resultado.
  if (!cfg) return noContent();
  const len = Number(request.headers.get('content-length') ?? 0);
  if (len > 4096) return noContent();

  const input = toInput(request, url, d);
  const c = normalize(input.headers);
  if (checkAllowlist(input, c.ua, cfg).rule?.startsWith('platform')) return noContent();

  const parsed = parseBeacon(await request.text(), {
    minVersion: cfg.snippetMinVersion,
    currentVersion: cfg.snippetCurrentVersion,
    ownHosts: cfg.ownHosts,
    safeHosts: cfg.safeHosts,
  });
  ctx.waitUntil(
    d.sink
      .write({
        kind: 'beacon',
        ts: input.ts,
        requestId: input.requestId,
        fp: serverFingerprint(c, input.ip),
        country: input.country ?? null,
        asn: input.asn ?? null,
        ok: parsed.ok,
        reason: parsed.ok ? null : parsed.reason,
        beacon: parsed.ok ? parsed.beacon : null,
        consistent: parsed.ok ? beaconConsistent(parsed.beacon, cfg.allocation.globalPct) : null,
        configVersion: cfg.version,
      })
      .catch(() => undefined),
  );
  return noContent();
}

async function enforce(
  request: Request,
  rec: DecisionRecord,
  cfg: DesvioConfig,
  d: Deps,
): Promise<{ res: Response; action: EnforcedAction }> {
  if (rec.policy.action === 'block') {
    return {
      res: new Response('Forbidden', { status: 403, headers: { 'cache-control': 'no-store' } }),
      action: 'blocked',
    };
  }

  if (rec.policy.action === 'rate_limit' && rec.rateLimitApplied) {
    try {
      const minute = Math.floor(rec.ts / 60_000);
      const n = await d.ledger.incr(`rl:${rec.fp}:${minute}`, 120);
      if (n > cfg.rateLimitPerMin) {
        return {
          res: new Response('Too Many Requests', {
            status: 429,
            headers: { 'retry-after': '60', 'cache-control': 'no-store' },
          }),
          action: 'rate_limited',
        };
      }
    } catch {
      // ledger fora: não limita (abre)
    }
  }

  if (rec.decision === 'ENCAMINHAR' && rec.location) {
    const location = rec.location;
    return {
      res: new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store' } }),
      action: 'redirected',
    };
  }

  if (rec.decision === 'REDUZIDA') {
    // Página alternativa do domínio tem prioridade; sem ela, a variante por query (como antes).
    const decoy = safePageFor(cfg, rec.host);
    const page = decoy ? await fetchDecoy(decoy, d) : cfg.variant ? await fetchVariant(request, cfg.variant, d) : null;
    if (page) return { res: noStoreHtml(page), action: 'reduced' };
    // Sem página/variante utilizável: o visitante recebe a página completa e o log diz isso (REDUZIDA + served).
  }

  return { res: noStoreHtml(await d.upstream(withoutVariantParam(request, cfg.variant))), action: 'served' };
}

export function createHandler(d: Deps) {
  return async (request: Request, ctx: Ctx): Promise<Response> => {
    const url = new URL(request.url);
    const cfg = await d.config.get();

    if (request.method === 'POST' && url.pathname === '/o') {
      return handleBeacon(request, url, cfg, d, ctx);
    }
    // Sem config válida o edge é transparente: nunca redireciona às cegas.
    if (!cfg) return d.upstream(request);
    // Host de página segura: serve a página do host e NÃO decide nada (sem regra, alocação, score, política nem log de decisão).
    if (isSafeHost(cfg, url.hostname)) return noStoreHtml(await d.upstream(withoutVariantParam(request, cfg.variant)));

    const input = toInput(request, url, d);
    let rec: DecisionRecord;
    try {
      rec = await decide(input, cfg, d.ledger);
    } catch (e) {
      d.onError?.(e);
      return d.upstream(request);
    }

    const { res, action } = await enforce(request, rec, cfg, d);
    ctx.waitUntil(
      d.sink
        .write({ kind: 'decision', input, record: rec, action, status: res.status })
        .catch(() => undefined),
    );
    return res;
  };
}
