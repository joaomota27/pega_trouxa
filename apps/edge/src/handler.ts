import {
  beaconConsistent,
  checkAllowlist,
  decide,
  isOwnHost,
  isSafeHost,
  normalize,
  parseBeacon,
  PREVIEW_PARAM,
  REDIRECT_MARK,
  serverFingerprint,
  type DecisionRecord,
  type DesvioConfig,
  type RequestInput,
} from '@desvio/core';
import { aiRobotsTxt, withAiShield } from './ai-shield';
import { handleCloneBeacon, handleGo, handleHostClone, type CloneDeps } from './cloak';
import type { ConfigSource, Ctx, EnforcedAction, Ledger, LogSink } from './ports';
import type { Upstream } from './upstream';

export interface Deps {
  config: ConfigSource;
  ledger: Ledger;
  sink: LogSink;
  upstream: Upstream;
  clone: CloneDeps;
  now: () => number;
  newId: () => string;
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

/**
 * O contador de saltos (`dvr`) e a visão de teste (`__v`) são só do sistema: somem da requisição antes da origem,
 * em todo caminho (página completa, host safe e fallback). A origem nunca os vê.
 */
function withoutInternalParams(request: Request): Request {
  const u = new URL(request.url);
  if (!u.searchParams.has(REDIRECT_MARK) && !u.searchParams.has(PREVIEW_PARAM)) return request;
  u.searchParams.delete(REDIRECT_MARK);
  u.searchParams.delete(PREVIEW_PARAM);
  return new Request(u.toString(), request);
}

const noContent = (): Response => new Response(null, { status: 204 });

/** POST /o — beacon do snippet de recuperação (modelo antigo, por host). Terminal: sempre 204. */
async function handleBeacon(request: Request, url: URL, cfg: DesvioConfig | null, d: Deps, ctx: Ctx) {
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

  // REDUZIDA = página segura: 302 para a safe_url do domínio. Nunca busca nem re-serve a página; nunca 404 nem 403.
  if (rec.decision === 'REDUZIDA' && rec.location) {
    return {
      res: new Response(null, { status: 302, headers: { location: rec.location, 'cache-control': 'no-store' } }),
      action: 'reduced',
    };
  }

  const served = noStoreHtml(await d.upstream(withoutInternalParams(request)));
  const own = isOwnHost(new URL(request.url).hostname, cfg.ownHosts);
  return { res: own ? withAiShield(served) : served, action: 'served' };
}

/**
 * robots.txt dos domínios próprios com o Escudo anti-IA ligado (aiPolicy = block):
 * parte do robots.txt da origem (se existir) e acrescenta o bloqueio dos robôs de IA.
 */
async function handleAiRobots(request: Request, d: Deps): Promise<Response> {
  let origin: string | null = null;
  try {
    const res = await d.upstream(request);
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    if (res.ok && ct.includes('text/plain')) origin = (await res.text()).slice(0, 20_000);
  } catch {
    // origem fora do ar ou sem robots.txt: devolve só as regras de IA
  }
  return new Response(aiRobotsTxt(origin), {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' },
  });
}

export function createHandler(d: Deps) {
  return async (request: Request, ctx: Ctx): Promise<Response> => {
    const url = new URL(request.url);

    // Beacon do guard de clone. Antes de tudo: o guard roda em página de terceiro, sem config global.
    if (request.method === 'POST' && url.pathname === '/g') {
      return handleCloneBeacon(request, d.clone);
    }

    const cfg = await d.config.get();

    if (request.method === 'POST' && url.pathname === '/o') {
      return handleBeacon(request, url, cfg, d, ctx);
    }

    // Link do anúncio. Não depende da config global: a campanha vem da própria chave do KV.
    if (url.pathname.startsWith('/go/')) {
      return handleGo(request, url, d.clone, ctx);
    }

    // Sem config válida o edge é transparente: nunca redireciona às cegas.
    if (!cfg) return d.upstream(request);

    // Escudo anti-IA: robots.txt dos seus domínios passa a proibir os robôs de IA conhecidos.
    if (
      request.method === 'GET' &&
      url.pathname === '/robots.txt' &&
      cfg.aiPolicy === 'block' &&
      isOwnHost(url.hostname, cfg.ownHosts)
    ) {
      return handleAiRobots(request, d);
    }

    // Host de página segura: serve a página do host e NÃO decide nada.
    if (isSafeHost(cfg, url.hostname)) return noStoreHtml(await d.upstream(withoutInternalParams(request)));

    // Clone que ainda aponta o DNS para cá: só navegação, senão os assets do clone quebram.
    const cloned = await handleHostClone(request, url, d.clone, cfg.ownHosts, ctx);
    if (cloned) return cloned;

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
