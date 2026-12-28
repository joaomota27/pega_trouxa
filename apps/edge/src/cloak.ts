import {
  buildRecoveryUrl,
  cloneFp,
  decideCloak,
  decideCloneGuard,
  makeRcid,
  type Campaign,
  type CloneGuard,
} from '@desvio/core';
import type { Ctx, Ledger } from './ports';

export interface CampaignSource {
  get(slug: string): Promise<Campaign | null>;
}

export interface ClickRow {
  kind: 'click';
  campaignId: string;
  ts: number;
  verdict: string;
  delivered: string;
  code: string;
  shadow: boolean;
  test: boolean;
  country: string | null;
  asn: number | null;
  asOrg: string | null;
  ua: string | null;
  referer: string | null;
  search: string;
  fp: string;
  rcid: string | null;
}

export interface ClickSink {
  write(row: ClickRow): Promise<void>;
}

export interface CloneDeps {
  campaigns: CampaignSource;
  ledger: Ledger;
  clicks: ClickSink;
  /** destino do link quando o snapshot da campanha sumiu: nunca 404 no anúncio */
  fallbackUrl: string;
  now: () => number;
  newId: () => string;
}

const GO = /^\/go\/([a-z0-9][a-z0-9-]{0,38}[a-z0-9])$/;
const enc = new TextEncoder();

async function sign(secret: string, campaignId: string, rcid: string, ts: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${campaignId}.${rcid}.${ts}`));
  return btoa(String.fromCharCode(...new Uint8Array(mac))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Destino do 302: parâmetros de campanha + rcid + contador de saltos, nunca os internos. */
function withAttribution(go: string, search: string, rcid: string): string {
  const out = new URL(buildRecoveryUrl(go, search, rcid));
  out.searchParams.delete('__v');
  out.searchParams.delete('__t');
  return out.toString();
}

interface Cf {
  country?: string;
  asn?: number;
  asOrganization?: string;
  timezone?: string;
}

function clientFp(request: Request): string {
  const cf = (request as unknown as { cf?: Cf }).cf;
  return cloneFp({
    ua: request.headers.get('user-agent') ?? '',
    lang: request.headers.get('accept-language') ?? '',
    platform: (request.headers.get('sec-ch-ua-platform') ?? '').replace(/"/g, ''),
    tz: cf?.timezone ?? '',
  });
}

/**
 * POST /g — beacon do guard instalado na página do clone.
 * Sempre 204, menos quando há redirect (200 com { go }). O snippet só navega se receber `go`.
 */
export async function handleCloneBeacon(request: Request, d: CloneDeps): Promise<Response> {
  const noContent = new Response(null, { status: 204 });
  if (Number(request.headers.get('content-length') ?? 0) > 4096) return noContent;

  const body = (await request.json().catch(() => null)) as
    | { c?: string; host?: string; q?: string; dvr?: number }
    | null;
  if (!body?.c || !body.host) return noContent;

  const campaign = await d.campaigns.get(body.c);
  if (!campaign) return noContent;

  const guard: CloneGuard = campaign.cloneGuard;
  const cf = (request as unknown as { cf?: Cf }).cf;
  const fp = clientFp(request);
  const dvr = Number.isInteger(body.dvr) ? (body.dvr as number) : 0;

  // Retorno = a primeira vez que este fp aparece neste host. O próprio touch marca e devolve.
  const returning = (await d.ledger.touch(`cl:${campaign.id}:${fp}:${body.host}`, 86_400)) === 'returning';

  // Conta todo beacon, não só o redirect: o teto fica conservador de propósito.
  const hour = Math.floor(d.now() / 3_600_000);
  const capCount = await d.ledger.incr(`clcap:${campaign.id}:${body.host}:${hour}`, 7200);

  const targetUrl = guard.target === 'url' ? guard.url : guard.target === 'safe' ? campaign.safeUrl : undefined;
  const rnd = Math.floor(Math.random() * 100);

  const decision = decideCloneGuard(
    { host: body.host, isOwn: false, returning, dvr, rnd, capCount },
    guard,
    typeof targetUrl === 'string' && targetUrl.startsWith('https://'),
  );

  let go: string | null = null;
  if (decision.action === 'redirect' && targetUrl) {
    const rcid = makeRcid(d.now(), d.newId());
    const ts = Math.floor(d.now() / 1000);
    const url = new URL(targetUrl);
    if (guard.target === 'backend') {
      url.searchParams.set('c', campaign.slug);
      url.searchParams.set('rcid', rcid);
      url.searchParams.set('ts', String(ts));
      url.searchParams.set('sig', await sign(campaign.cloneSecret, campaign.id, rcid, ts));
    }
    for (const [k, v] of new URLSearchParams(body.q ?? '')) {
      if (k !== 'dvr' && k !== '__v' && !url.searchParams.has(k)) url.searchParams.set(k, v);
    }
    url.searchParams.set('dvr', String(dvr + 1));
    go = url.toString();
  }

  await d.clicks
    .write({
      kind: 'click',
      campaignId: campaign.id,
      ts: d.now(),
      verdict: 'safe',
      delivered: go ? 'offer' : 'safe',
      code: `clone_${decision.code}`,
      shadow: false,
      test: false,
      country: cf?.country ?? null,
      asn: cf?.asn ?? null,
      asOrg: cf?.asOrganization ?? null,
      ua: request.headers.get('user-agent')?.slice(0, 400) ?? null,
      referer: request.headers.get('referer')?.slice(0, 400) ?? null,
      search: (body.q ?? '').slice(0, 1000),
      fp,
      rcid: go ? new URL(go).searchParams.get('rcid') : null,
    })
    .catch(() => undefined);

  return Response.json({ go }, { headers: { 'cache-control': 'no-store' } });
}

/** GET /go/:slug — a decisão do cloaker. */
export async function handleGo(request: Request, url: URL, d: CloneDeps, ctx: Ctx): Promise<Response> {
  const m = GO.exec(url.pathname);
  if (!m?.[1]) return new Response('not found', { status: 404 });

  const campaign = await d.campaigns.get(m[1]);
  if (!campaign) return Response.redirect(d.fallbackUrl, 302);

  const cf = (request as unknown as { cf?: Cf }).cf;
  const input = {
    ip: request.headers.get('cf-connecting-ip') ?? '0.0.0.0',
    headers: Object.fromEntries(request.headers) as Record<string, string>,
    ...(cf?.asn !== undefined ? { asn: cf.asn } : {}),
    ...(cf?.country !== undefined ? { country: cf.country } : {}),
  };

  const r = decideCloak(input, campaign);
  const base = r.delivered === 'SAFE' ? campaign.safeUrl : campaign.offerUrl;
  const rcid = makeRcid(d.now(), d.newId());

  ctx.waitUntil(
    d.clicks
      .write({
        kind: 'click',
        campaignId: campaign.id,
        ts: d.now(),
        verdict: r.verdict.toLowerCase(),
        delivered: r.delivered.toLowerCase(),
        code: r.code,
        shadow: r.shadow,
        test: url.searchParams.has('__v'),
        country: cf?.country ?? null,
        asn: cf?.asn ?? null,
        asOrg: cf?.asOrganization ?? null,
        ua: request.headers.get('user-agent')?.slice(0, 400) ?? null,
        referer: request.headers.get('referer')?.slice(0, 400) ?? null,
        search: url.search.slice(0, 1000),
        fp: clientFp(request),
        rcid,
      })
      .catch(() => undefined),
  );

  return new Response(null, {
    status: 302,
    headers: {
      location: withAttribution(base, url.search, rcid),
      'cache-control': 'private, max-age=0, must-revalidate',
      // sem vary, CDN cacheia e serve a oferta ao revisor
      vary: 'user-agent, sec-ch-ua, sec-ch-ua-mobile, sec-ch-ua-platform, referer',
      'x-cloak': r.code,
    },
  });
}

/**
 * Clone que ainda aponta o DNS para cá: host estranho em requisição de navegação.
 * Sem o filtro de `navigate`, o edge mandaria /assets/app.js do clone para o backend e a página quebra.
 */
export async function handleHostClone(
  request: Request,
  url: URL,
  d: CloneDeps,
  ownHosts: readonly string[],
  ctx: Ctx,
): Promise<Response | null> {
  if (request.headers.get('sec-fetch-mode') !== 'navigate') return null;
  if (!GO.test(url.pathname)) return null;
  const host = url.hostname;
  if (ownHosts.some((h) => host === h || host.endsWith(`.${h}`))) return null;
  return handleGo(request, url, d, ctx);
}
