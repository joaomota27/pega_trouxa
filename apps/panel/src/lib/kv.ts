import type { DesvioConfig } from '@desvio/core';

export interface KvTarget {
  accountId: string;
  namespaceId: string;
  token: string;
  key: string;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const valueUrl = (t: KvTarget): string =>
  `https://api.cloudflare.com/client/v4/accounts/${t.accountId}/storage/kv/namespaces/${t.namespaceId}/values/${encodeURIComponent(t.key)}`;

/**
 * Publica o snapshot no KV do edge e LÊ DE VOLTA para conferir a versão. Sem a leitura, um
 * PUT aceito mas gravado no namespace errado pareceria sucesso.
 */
export async function pushSnapshot(
  t: KvTarget,
  cfg: DesvioConfig,
  doFetch: Fetch = (u, i) => fetch(u, i),
): Promise<{ ok: true } | { ok: false; error: string }> {
  const auth = { authorization: `Bearer ${t.token}` };
  try {
    const put = await doFetch(valueUrl(t), {
      method: 'PUT',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify(cfg),
    });
    if (!put.ok) return { ok: false, error: `KV recusou a escrita (HTTP ${put.status})` };
    const get = await doFetch(valueUrl(t), { headers: auth });
    if (!get.ok) return { ok: false, error: `escrito, mas a leitura de conferência falhou (HTTP ${get.status})` };
    const back = (await get.json()) as { version?: string };
    if (back.version !== cfg.version) {
      return { ok: false, error: `KV devolveu a versão ${String(back.version)}, esperada ${cfg.version}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `falha de rede no KV: ${e instanceof Error ? e.message : String(e)}` };
  }
}
