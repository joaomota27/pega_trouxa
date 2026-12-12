import { describe, expect, it } from 'vitest';
import { ensureRoute, removeRoute, zoneCandidates } from '../src/lib/cf-routes';

const T = { token: 'tok', script: 'desvio-edge' };

interface Call { method: string; url: string; body?: unknown }

/** Cloudflare falso: zonas e rotas em memória. */
function fake(opts: { zones?: Record<string, string>; routes?: Record<string, { id: string; pattern: string; script?: string }[]>; status?: number } = {}) {
  const calls: Call[] = [];
  const routes = opts.routes ?? {};
  const f = async (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const json = (result: unknown, status = 200) =>
      new Response(JSON.stringify({ success: status < 400, result, errors: status < 400 ? [] : [{ message: 'x' }] }), { status });
    if (opts.status) return json(null, opts.status);
    const u = new URL(url);
    if (u.pathname === '/client/v4/zones') {
      const id = opts.zones?.[u.searchParams.get('name') ?? ''];
      return json(id ? [{ id }] : []);
    }
    const m = u.pathname.match(/\/zones\/([^/]+)\/workers\/routes(?:\/(.+))?$/);
    if (m) {
      const list = (routes[m[1]!] ??= []);
      if (method === 'GET') return json(list);
      if (method === 'POST') {
        list.push({ id: `r${list.length + 1}`, pattern: body.pattern, script: body.script });
        return json({});
      }
      if (method === 'DELETE') {
        const i = list.findIndex((r) => r.id === m[2]);
        if (i >= 0) list.splice(i, 1);
        return json({});
      }
    }
    return json(null, 404);
  };
  return { f, calls, routes };
}

describe('zoneCandidates', () => {
  it('tenta do host mais específico até o domínio de 2 rótulos', () => {
    expect(zoneCandidates('a.b.exemplo.com.br')).toEqual(['a.b.exemplo.com.br', 'b.exemplo.com.br', 'exemplo.com.br', 'com.br']);
    expect(zoneCandidates('Exemplo.com.')).toEqual(['exemplo.com']);
  });
});

describe('ensureRoute', () => {
  it('subdomínio: acha a zona do domínio pai e cria host/* para o Worker', async () => {
    const c = fake({ zones: { 'exemplo.com.br': 'z1' } });
    const r = await ensureRoute(T, 'oferta.exemplo.com.br', c.f);
    expect(r).toEqual({ ok: true, note: 'rota criada' });
    expect(c.routes['z1']).toEqual([{ id: 'r1', pattern: 'oferta.exemplo.com.br/*', script: 'desvio-edge' }]);
  });

  it('é idempotente: segunda chamada não cria outra rota', async () => {
    const c = fake({ zones: { 'a.com': 'z1' } });
    await ensureRoute(T, 'a.com', c.f);
    const r = await ensureRoute(T, 'a.com', c.f);
    expect(r).toEqual({ ok: true, note: 'rota já existia' });
    expect(c.routes['z1']).toHaveLength(1);
  });

  it('não sobrescreve rota que aponta para outro Worker', async () => {
    const c = fake({ zones: { 'a.com': 'z1' }, routes: { z1: [{ id: 'x', pattern: 'a.com/*', script: 'outro' }] } });
    const r = await ensureRoute(T, 'a.com', c.f);
    expect(r.ok).toBe(false);
    expect(c.calls.some((x) => x.method === 'POST')).toBe(false);
  });

  it('domínio fora da conta: erro claro, nada criado', async () => {
    const c = fake({ zones: {} });
    const r = await ensureRoute(T, 'fora.com', c.f);
    expect(r).toMatchObject({ ok: false });
    expect(c.calls.some((x) => x.method === 'POST')).toBe(false);
  });

  it('403: diz que faltam permissões do token', async () => {
    const c = fake({ status: 403 });
    const r = await ensureRoute(T, 'a.com', c.f);
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toMatch(/permissão/);
  });

  it('manda o token no header e nunca na URL', async () => {
    const seen: string[] = [];
    const c = fake({ zones: { 'a.com': 'z1' } });
    await ensureRoute(T, 'a.com', async (u, i) => {
      seen.push(u, String((i?.headers as Record<string, string>)['authorization']));
      return c.f(u, i);
    });
    expect(seen.filter((s) => s.startsWith('http')).every((u) => !u.includes('tok'))).toBe(true);
    expect(seen).toContain('Bearer tok');
  });

  it('falha de rede vira erro, não exceção', async () => {
    const r = await ensureRoute(T, 'a.com', async () => {
      throw new Error('rede caiu');
    });
    expect(r).toEqual({ ok: false, error: 'rede caiu' });
  });
});

describe('removeRoute', () => {
  it('apaga só a rota do NOSSO Worker', async () => {
    const c = fake({
      zones: { 'a.com': 'z1' },
      routes: { z1: [{ id: '1', pattern: 'a.com/*', script: 'desvio-edge' }, { id: '2', pattern: 'b.a.com/*', script: 'desvio-edge' }] },
    });
    expect(await removeRoute(T, 'a.com', c.f)).toEqual({ ok: true, note: 'rota removida' });
    expect(c.routes['z1']!.map((r) => r.id)).toEqual(['2']);
  });

  it('não apaga rota de outro Worker', async () => {
    const c = fake({ zones: { 'a.com': 'z1' }, routes: { z1: [{ id: '1', pattern: 'a.com/*', script: 'outro' }] } });
    expect(await removeRoute(T, 'a.com', c.f)).toMatchObject({ ok: true });
    expect(c.routes['z1']).toHaveLength(1);
  });
});
