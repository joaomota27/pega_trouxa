import 'server-only';

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`variável de ambiente ausente: ${name}`);
  return v;
}

/** Lazy: `next build` não exige as variáveis, a primeira requisição sim. */
export const env = {
  databaseUrl: (): string => need('DATABASE_URL'),
  /** 32 bytes em base64 (openssl rand -base64 32): cifra o segredo TOTP no banco */
  totpKey: (): Buffer => {
    const k = Buffer.from(need('TOTP_ENC_KEY'), 'base64');
    if (k.length !== 32) throw new Error('TOTP_ENC_KEY deve decodificar para 32 bytes');
    return k;
  },
  /** KV do edge (opcional: sem isso, publicar só grava o snapshot no banco) */
  kv: (): { accountId: string; namespaceId: string; token: string; key: string } | null => {
    const accountId = process.env['CF_ACCOUNT_ID'];
    const namespaceId = process.env['CF_KV_NAMESPACE_ID'];
    const token = process.env['CF_API_TOKEN'];
    if (!accountId || !namespaceId || !token) return null;
    return { accountId, namespaceId, token, key: process.env['KV_CONFIG_KEY'] ?? 'config' };
  },
  /** Rotas do edge nos domínios (opcional: sem token, o painel só grava o domínio no banco) */
  routes: (): { token: string; script: string } | null => {
    const token = process.env['CF_API_TOKEN'];
    if (!token) return null;
    return { token, script: process.env['EDGE_SCRIPT_NAME'] ?? 'desvio-edge' };
  },
  /** token compartilhado com o consumidor da fila do edge (>= 32 caracteres). Ausente = ingestão desligada */
  ingestToken: (): string | null => {
    const t = process.env['INGEST_TOKEN'];
    return t && t.length >= 32 ? t : null;
  },
  /** origem pública do edge, usada no snippet */
  edgeUrl: (): string | null => process.env['EDGE_URL'] ?? null,
  secureCookies: (): boolean => process.env.NODE_ENV === 'production',
};
