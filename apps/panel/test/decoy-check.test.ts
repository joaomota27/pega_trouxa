import { describe, expect, it } from 'vitest';
import { checkDecoy, publicHttpsUrl } from '../src/lib/decoy-check';

const page = (body: string, status = 200, type = 'text/html; charset=utf-8') => new Response(body, { status, headers: { 'content-type': type } });
const fakeFetch = (map: Record<string, Response | Error>): typeof fetch => ((url: string) => {
  const r = map[url];
  if (r instanceof Error) return Promise.reject(r);
  return Promise.resolve(r ?? page('', 404));
}) as unknown as typeof fetch;

describe('página sem preço: conferência antes de gravar', () => {
  const FULL = 'https://meusite.com.br/';
  const DECOY = 'https://semprecos.example/oferta';

  it('só https público: recusa http, IP, localhost, rede interna e credencial na URL', () => {
    for (const u of ['http://a.com', 'https://127.0.0.1/x', 'https://10.0.0.5', 'https://localhost/x', 'https://x.internal/a', 'https://[::1]/', 'https://user:pw@a.com', 'https://semponto', 'lixo']) {
      expect(publicHttpsUrl(u), u).toBeNull();
    }
    expect(publicHttpsUrl('https://semprecos.example/oferta')?.hostname).toBe('semprecos.example');
  });

  it('páginas diferentes: ok', async () => {
    const f = fakeFetch({ [FULL]: page('<h1>Oferta R$ 97</h1>'), [DECOY]: page('<h1>Oferta</h1>') });
    expect(await checkDecoy(FULL, DECOY, f)).toEqual({ ok: true });
  });

  it('HTML idêntico (mesmo com espaços e quebras diferentes) bloqueia', async () => {
    const f = fakeFetch({ [FULL]: page('<h1>Oferta</h1>\n<p>x</p>'), [DECOY]: page('<h1>Oferta</h1>   <p>x</p>\n') });
    const r = await checkDecoy(FULL, DECOY, f);
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toMatch(/idêntica/);
  });

  it('decoy fora do ar, não-HTML ou erro de rede: bloqueia com motivo', async () => {
    expect(await checkDecoy(FULL, DECOY, fakeFetch({ [FULL]: page('x') }))).toMatchObject({ ok: false });
    expect(await checkDecoy(FULL, DECOY, fakeFetch({ [FULL]: page('x'), [DECOY]: page('{}', 200, 'application/json') }))).toMatchObject({ ok: false });
    expect(await checkDecoy(FULL, DECOY, fakeFetch({ [FULL]: page('x'), [DECOY]: new Error('rede') }))).toMatchObject({ ok: false });
  });

  it('página completa inacessível: grava com aviso (não dá para comparar)', async () => {
    const r = await checkDecoy(FULL, DECOY, fakeFetch({ [DECOY]: page('<p>y</p>') }));
    expect(r).toMatchObject({ ok: true });
    expect((r as { warning?: string }).warning).toMatch(/comparar/);
  });
});
