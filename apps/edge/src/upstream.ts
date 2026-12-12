export type Upstream = (req: Request) => Promise<Response>;

/**
 * Origem que serve o HTML. O edge só escolhe quem responde; não altera o corpo.
 * Com ORIGIN_URL, reescreve esquema/host/porta e mantém caminho e query.
 * Sem ela, repassa a requisição como veio (worker em rota da própria zona).
 */
export function makeUpstream(originUrl: string | undefined, doFetch: typeof fetch = fetch): Upstream {
  if (!originUrl) return (req) => doFetch(req);
  const origin = new URL(originUrl);
  return (req) => {
    const u = new URL(req.url);
    u.protocol = origin.protocol;
    u.host = origin.host;
    return doFetch(new Request(u.toString(), req));
  };
}
