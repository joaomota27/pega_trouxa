import { normalizeHost } from '@desvio/core';
import { recordAudit, type Actor } from './audit';
import type { Sql } from './sql';

export interface DomainRow {
  id: string;
  host: string;
  label: string | null;
  enabled: boolean;
  /** página alternativa (sem preço) deste domínio; null = usa a variante por query */
  decoy_url: string | null;
  created_at: Date;
}

export class DomainError extends Error {
  constructor(
    readonly code: 'invalid' | 'exists' | 'not_found' | 'bad_decoy',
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

export async function addDomain(q: Sql, actor: Actor, input: string, label?: string): Promise<DomainRow> {
  const host = cleanHost(input);
  return q.tx(async (t) => {
    const [dup] = await t.query('select 1 from domains where host = $1', [host]);
    if (dup) throw new DomainError('exists', `${host} já cadastrado`);
    const [row] = await t.query<DomainRow>('insert into domains (host, label) values ($1, $2) returning *', [host, label ?? null]);
    if (!row) throw new Error('insert sem retorno');
    await recordAudit(t, { actor, entity: 'domain', entityId: host, action: 'create', before: null, after: { host, label: label ?? null, enabled: true } });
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
export async function setDomainDecoy(q: Sql, actor: Actor, host: string, url: string | null): Promise<void> {
  const h = cleanHost(host);
  const next = (url ?? '').trim() === '' ? null : (url as string).trim();
  if (next !== null) {
    let ok = false;
    try {
      ok = new URL(next).protocol === 'https:' && next.length <= 2048 && !/\s/.test(next);
    } catch {
      ok = false;
    }
    if (!ok) throw new DomainError('bad_decoy', 'a página sem preço precisa ser um endereço https:// válido');
  }
  return q.tx(async (t) => {
    const [cur] = await t.query<DomainRow>('select * from domains where host = $1', [h]);
    if (!cur) throw new DomainError('not_found', `${h} não existe`);
    if (cur.decoy_url === next) return;
    await t.query('update domains set decoy_url = $2 where host = $1', [h, next]);
    await recordAudit(t, { actor, entity: 'domain', entityId: h, action: 'update', before: { decoyUrl: cur.decoy_url }, after: { decoyUrl: next } });
  });
}
