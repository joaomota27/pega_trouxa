export interface RouteTarget {
  token: string;
  /** nome do Worker do edge (wrangler.toml: name) */
  script: string;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export type RouteResult = { ok: true; note: string } | { ok: false; error: string };

const API = 'https://api.cloudflare.com/client/v4';

interface Envelope<T> {
  success?: boolean;
  result?: T;
  errors?: { message?: string }[];
}

class CfError extends Error {}

async function call<T>(t: RouteTarget, doFetch: Fetch, path: string, init?: RequestInit): Promise<T> {
  const res = await doFetch(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${t.token}`, 'content-type': 'application/json' },
  });
  let body: Envelope<T> = {};
  try {
    body = (await res.json()) as Envelope<T>;
  } catch {
    /* corpo não-JSON: cai no erro de status abaixo */
  }
  if (res.status === 401 || res.status === 403) {
    throw new CfError('o token da Cloudflare não tem permissão (precisa de Zone: Read e Workers Routes: Edit)');
  }
  if (!res.ok || body.success === false) {
    const msg = body.errors?.[0]?.message;
    throw new CfError(`Cloudflare recusou (HTTP ${res.status}${msg ? `: ${msg}` : ''})`);
  }
  return body.result as T;
}

/** "a.b.example.com.br" → ["a.b.example.com.br", "b.example.com.br", "example.com.br"] (mínimo 2 rótulos). */
export function zoneCandidates(host: string): string[] {
  const labels = host.toLowerCase().replace(/\.$/, '').split('.');
  const out: string[] = [];
  for (let i = 0; i <= labels.length - 2; i++) out.push(labels.slice(i).join('.'));
  return out;
}

async function findZone(t: RouteTarget, doFetch: Fetch, host: string): Promise<string | null> {
  for (const name of zoneCandidates(host)) {
    const zones = await call<{ id: string }[]>(t, doFetch, `/zones?name=${encodeURIComponent(name)}&status=active`);
    if (zones.length > 0) return zones[0]!.id;
  }
  return null;
}

interface Route {
  id: string;
  pattern: string;
  script?: string;
}

const patternOf = (host: string): string => `${host.toLowerCase()}/*`;

/** Liga o edge ao domínio: cria a rota `host/*` → Worker. Idempotente. */
export async function ensureRoute(t: RouteTarget, host: string, doFetch: Fetch = (u, i) => fetch(u, i)): Promise<RouteResult> {
  try {
    const zone = await findZone(t, doFetch, host);
    if (!zone) return { ok: false, error: `"${host}" não está em nenhuma zona ativa desta conta Cloudflare` };
    const routes = await call<Route[]>(t, doFetch, `/zones/${zone}/workers/routes`);
    const pattern = patternOf(host);
    const same = routes.find((r) => r.pattern === pattern);
    if (same) {
      if (same.script === t.script) return { ok: true, note: 'rota já existia' };
      return { ok: false, error: `a rota ${pattern} já aponta para outro Worker (${same.script ?? 'nenhum'}); não alterei` };
    }
    await call(t, doFetch, `/zones/${zone}/workers/routes`, {
      method: 'POST',
      body: JSON.stringify({ pattern, script: t.script }),
    });
    return { ok: true, note: 'rota criada' };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Desliga o edge do domínio. Só apaga rota que aponta para o NOSSO Worker. */
export async function removeRoute(t: RouteTarget, host: string, doFetch: Fetch = (u, i) => fetch(u, i)): Promise<RouteResult> {
  try {
    const zone = await findZone(t, doFetch, host);
    if (!zone) return { ok: true, note: 'sem zona na conta; nada a remover' };
    const routes = await call<Route[]>(t, doFetch, `/zones/${zone}/workers/routes`);
    const mine = routes.find((r) => r.pattern === patternOf(host) && r.script === t.script);
    if (!mine) return { ok: true, note: 'sem rota nossa; nada a remover' };
    await call(t, doFetch, `/zones/${zone}/workers/routes/${mine.id}`, { method: 'DELETE' });
    return { ok: true, note: 'rota removida' };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
