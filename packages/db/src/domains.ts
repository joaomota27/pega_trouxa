import { isOwnHost, normalizeHost } from '@desvio/core';
import { recordAudit, type Actor } from './audit';
import type { Sql } from './sql';

export interface DomainRow {
  id: string;
  host: string;
  label: string | null;
  enabled: boolean;
  /** `own` = site do operador; `safe` = domínio da página segura (nunca é próprio) */
  kind: 'own' | 'safe';
  /** página segura deste domínio `own` (a URL está num host `safe`); null = sem página segura (safe_unavailable) */
  safe_url: string | null;
  created_at: Date;
}

export class DomainError extends Error {
  constructor(
    readonly code: 'invalid' | 'exists' | 'not_found' | 'bad_safe_url' | 'overlap',
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

/** Entrada do painel → host normalizado, ou erro. Aceita URL colada por engano. */
export function cleanHost(input: string): string {
  const raw = input.trim().replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0] ?? '';
  const host = normalizeHost(raw);
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) {
    throw new DomainError('invalid', `host inválido: "${input}"`);
  }
  return host;
}

export const listDomains = (q: Sql): Promise<DomainRow[]> =>
  q.query<DomainRow>('select * from domains order by host');

export async function addDomain(q: Sql, actor: Actor, input: string, label?: string, kind: 'own' | 'safe' = 'own'): Promise<DomainRow> {
  const host = cleanHost(input);
  return q.tx(async (t) => {
    const [dup] = await t.query('select 1 from domains where host = $1', [host]);
    if (dup) throw new DomainError('exists', `${host} já cadastrado`);
    // Host safe nunca é próprio: um não pode estar coberto (igual ou subdomínio) pelo outro.
    const others = await t.query<{ host: string }>('select host from domains where kind <> $1', [kind]);
    const clash = others.find((o) => isOwnHost(host, [o.host]) || isOwnHost(o.host, [host]));
    if (clash) throw new DomainError('overlap', `${host} se sobrepõe a ${clash.host}, que é de outro tipo: um domínio de página segura nunca pode ser (nem conter) um site seu`);
    const [row] = await t.query<DomainRow>('insert into domains (host, label, kind) values ($1, $2, $3) returning *', [host, label ?? null, kind]);
    if (!row) throw new Error('insert sem retorno');
    await recordAudit(t, { actor, entity: 'domain', entityId: host, action: 'create', before: null, after: { host, label: label ?? null, kind, enabled: true } });
    return row;
  });
}

export async function setDomainEnabled(q: Sql, actor: Actor, host: string, enabled: boolean): Promise<void> {
  const h = cleanHost(host);
  return q.tx(async (t) => {
    const [cur] = await t.query<DomainRow>('select * from domains where host = $1', [h]);
    if (!cur) throw new DomainError('not_found', `${h} não existe`);
    if (cur.enabled === enabled) return;
    await t.query('update domains set enabled = $2 where host = $1', [h, enabled]);
    await recordAudit(t, { actor, entity: 'domain', entityId: h, action: 'update', before: { enabled: cur.enabled }, after: { enabled } });
  });
}

export async function removeDomain(q: Sql, actor: Actor, host: string): Promise<void> {
  const h = cleanHost(host);
  return q.tx(async (t) => {
    const [cur] = await t.query<DomainRow>('select * from domains where host = $1', [h]);
    if (!cur) throw new DomainError('not_found', `${h} não existe`);
    await t.query('delete from domains where host = $1', [h]);
    await recordAudit(t, { actor, entity: 'domain', entityId: h, action: 'delete', before: { host: h, label: cur.label, enabled: cur.enabled }, after: null });
  });
}

/** Grava (ou limpa, com vazio/null) a página alternativa do domínio. Só https; a checagem de conteúdo é do chamador. */
export async function setDomainSafeUrl(q: Sql, actor: Actor, host: string, url: string | null): Promise<void> {
  const h = cleanHost(host);
  const next = (url ?? '').trim() === '' ? null : (url as string).trim();
  if (next !== null) {
    let ok = false;
    try {
      ok = new URL(next).protocol === 'https:' && next.length <= 2048 && !/\s/.test(next);
    } catch {
      ok = false;
    }
    if (!ok) throw new DomainError('bad_safe_url', 'a página sem preço precisa ser um endereço https:// válido');
  }
  return q.tx(async (t) => {
    const [cur] = await t.query<DomainRow>('select * from domains where host = $1', [h]);
    if (!cur) throw new DomainError('not_found', `${h} não existe`);
    if (next !== null) {
      if (cur.kind !== 'own') throw new DomainError('bad_safe_url', 'só um site seu (tipo "meu site") tem página segura');
      const safe = await t.query<{ host: string }>(`select host from domains where kind = 'safe'`);
      const urlHost = new URL(next).hostname;
      if (!isOwnHost(urlHost, safe.map((x) => x.host))) {
        throw new DomainError('bad_safe_url', `o endereço ${urlHost} não é um domínio de página segura cadastrado. Cadastre-o antes, como tipo "página segura"`);
      }
    }
    if (cur.safe_url === next) return;
    await t.query('update domains set safe_url = $2 where host = $1', [h, next]);
    await recordAudit(t, { actor, entity: 'domain', entityId: h, action: 'update', before: { safeUrl: cur.safe_url }, after: { safeUrl: next } });
  });
}
