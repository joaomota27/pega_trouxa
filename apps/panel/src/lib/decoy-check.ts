/**
 * Confere a "página sem preço" antes de gravar: precisa abrir (200 + HTML) e NÃO pode ser idêntica à página completa
 * do mesmo site (senão o visitante "reduzido" veria exatamente o mesmo e o recurso não faria nada).
 * Quem busca é o servidor do painel: por isso só https, nunca localhost, IP direto ou nome interno.
 */
export type DecoyCheck = { ok: true; warning?: string } | { ok: false; error: string };

const MAX_BYTES = 2_000_000;

/** URL https com host público por nome. null se for IP, localhost, .local, .internal ou inválida. */
export function publicHttpsUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan')) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || h.startsWith('[')) return null; // IP literal (v4/v6)
  if (!h.includes('.')) return null;
  return u;
}

const normalize = (html: string): string => html.replace(/\s+/g, ' ').trim();

async function getHtml(url: string, f: typeof fetch): Promise<{ ok: true; html: string } | { ok: false; why: string }> {
  try {
    const res = await f(url, { headers: { accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(8000) });
    if (res.status !== 200) return { ok: false, why: `respondeu ${res.status}` };
    if (!(res.headers.get('content-type') ?? '').toLowerCase().includes('text/html')) return { ok: false, why: 'não devolveu uma página HTML' };
    const text = await res.text();
    if (text.length > MAX_BYTES) return { ok: false, why: 'é grande demais (acima de 2 MB)' };
    return { ok: true, html: text };
  } catch {
    return { ok: false, why: 'não abriu (fora do ar, lenta ou bloqueada)' };
  }
}

export async function checkDecoy(fullUrl: string, decoyUrl: string, f: typeof fetch = fetch): Promise<DecoyCheck> {
  if (publicHttpsUrl(decoyUrl) === null) return { ok: false, error: 'A página sem preço precisa ser um endereço https:// público (sem IP, localhost ou rede interna).' };
  const decoy = await getHtml(decoyUrl, f);
  if (!decoy.ok) return { ok: false, error: `A página sem preço ${decoy.why}. Confira o endereço.` };
  const full = await getHtml(fullUrl, f);
  if (!full.ok) return { ok: true, warning: `Não consegui abrir a página completa (${fullUrl}) para comparar: ela ${full.why}. Salvei mesmo assim; confira você mesmo que as duas são diferentes.` };
  if (normalize(full.html) === normalize(decoy.html)) return { ok: false, error: 'A página sem preço está idêntica à completa. Aponte para uma página que realmente não mostre o preço.' };
  return { ok: true };
}
