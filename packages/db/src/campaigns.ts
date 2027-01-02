import { SLUG_RE } from '@desvio/core';
import { recordAudit, type Actor } from './audit';
import { json, type Sql } from './sql';

export class CampaignError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CampaignError';
  }
}

export interface CampaignInput {
  name: string;
  slug: string;
  platform: 'meta' | 'google' | 'tiktok' | 'kwai' | 'taboola' | 'mgid' | 'outros';
  offerUrl: string;
  safeUrl: string;
  safeFallback?: string | null;
  domainId?: string | null;
  shadow?: boolean;
  challenge?: boolean;
  splitPct?: number;
  filters?: Record<string, unknown>;
  cloneGuard?: Record<string, unknown>;
}

export interface CampaignRow {
  id: string;
  account_id: string;
  name: string;
  slug: string;
  platform: string;
  domain_id: string | null;
  offer_url: string;
  safe_url: string;
  safe_fallback: string | null;
  status: string;
  shadow: boolean;
  challenge: boolean;
  split_pct: number;
  blocked_ips: string[];
  blocked_asns: number[];
  blocked_uas: string[];
  filters: Record<string, unknown>;
  clone_guard: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

const PLATFORMS = ['meta', 'google', 'tiktok', 'kwai', 'taboola', 'mgid', 'outros'];

function https(v: unknown, field: string): string {
  if (typeof v !== 'string') throw new CampaignError(`${field}: obrigatório`);
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new CampaignError(`${field}: URL inválida`);
  }
  if (u.protocol !== 'https:') throw new CampaignError(`${field}: precisa ser https`);
  return u.toString();
}

function check(i: CampaignInput): CampaignInput {
  if (!i.name.trim()) throw new CampaignError('nome: obrigatório');
  if (!SLUG_RE.test(i.slug)) throw new CampaignError('slug: use minúsculas, números e hífen, 2 a 40');
  if (!PLATFORMS.includes(i.platform)) throw new CampaignError('plataforma inválida');
  https(i.offerUrl, 'página de oferta');
  https(i.safeUrl, 'página segura');
  if (i.safeFallback) https(i.safeFallback, 'reserva da página segura');
  const split = i.splitPct ?? 0;
  if (!Number.isInteger(split) || split < 0 || split > 100) throw new CampaignError('split: inteiro 0-100');
  return { ...i, name: i.name.trim(), splitPct: split };
}

export function listCampaigns(q: Sql, accountId: string): Promise<CampaignRow[]> {
  return q.query<CampaignRow>('select * from campaigns where account_id = $1 order by created_at desc', [accountId]);
}

export async function getCampaign(q: Sql, accountId: string, id: string): Promise<CampaignRow | null> {
  const [row] = await q.query<CampaignRow>('select * from campaigns where id = $1 and account_id = $2', [id, accountId]);
  return row ?? null;
}

export async function getCampaignBySlug(q: Sql, slug: string): Promise<CampaignRow | null> {
  const [row] = await q.query<CampaignRow>('select * from campaigns where slug = $1', [slug]);
  return row ?? null;
}

export async function createCampaign(q: Sql, accountId: string, actor: Actor, input: CampaignInput): Promise<string> {
  const i = check(input);
  return q.tx(async (t) => {
    const [dup] = await t.query('select 1 from campaigns where slug = $1', [i.slug]);
    if (dup) throw new CampaignError(`slug "${i.slug}" já está em uso por outra campanha`);
    const [row] = await t.query<{ id: string }>(
      `insert into campaigns (account_id, name, slug, platform, domain_id, offer_url, safe_url, safe_fallback, shadow, challenge, split_pct, filters, clone_guard)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb) returning id`,
      [
        accountId, i.name, i.slug, i.platform, i.domainId ?? null, i.offerUrl, i.safeUrl, i.safeFallback ?? null,
        i.shadow === true, i.challenge === true, i.splitPct ?? 0,
        json(i.filters ?? {}), json(i.cloneGuard ?? {}),
      ],
    );
    if (!row) throw new CampaignError('não foi possível criar');
    await recordAudit(t, { actor, entity: 'campaign', entityId: row.id, action: 'create', before: null, after: { slug: i.slug } });
    return row.id;
  });
}

export async function updateCampaign(q: Sql, accountId: string, actor: Actor, id: string, input: CampaignInput): Promise<void> {
  const i = check(input);
  return q.tx(async (t) => {
    const before = await getCampaign(t, accountId, id);
    if (!before) throw new CampaignError('campanha não encontrada');
    const [dup] = await t.query('select 1 from campaigns where slug = $1 and id <> $2', [i.slug, id]);
    if (dup) throw new CampaignError(`slug "${i.slug}" já está em uso por outra campanha`);
    await t.query(
      `update campaigns set name=$3, slug=$4, platform=$5, domain_id=$6, offer_url=$7, safe_url=$8, safe_fallback=$9,
         shadow=$10, challenge=$11, split_pct=$12, filters=$13::jsonb, clone_guard=$14::jsonb, updated_at=now()
       where id=$1 and account_id=$2`,
      [
        id, accountId, i.name, i.slug, i.platform, i.domainId ?? null, i.offerUrl, i.safeUrl, i.safeFallback ?? null,
        i.shadow === true, i.challenge === true, i.splitPct ?? 0, json(i.filters ?? {}), json(i.cloneGuard ?? {}),
      ],
    );
    await recordAudit(t, { actor, entity: 'campaign', entityId: id, action: 'update', before: { slug: before.slug }, after: { slug: i.slug } });
  });
}

/** Liga, pausa e arquiva. Ativar exige que o domínio escolhido exista e esteja ligado (as páginas https já são garantidas no check). */
export function setStatus(q: Sql, accountId: string, actor: Actor, id: string, status: 'active' | 'paused' | 'archived'): Promise<void> {
  return q.tx(async (t) => {
    const before = await getCampaign(t, accountId, id);
    if (!before) throw new CampaignError('campanha não encontrada');
    if (status === 'active' && before.domain_id !== null) {
      const [d] = await t.query<{ ok: boolean }>(
        "select (enabled and kind = 'own') as ok from domains where id = $1",
        [before.domain_id],
      );
      if (d?.ok !== true) throw new CampaignError('o domínio da campanha não existe ou está desligado: cadastre em "Meus sites" ou troque o domínio da campanha');
    }
    await t.query('update campaigns set status = $3, updated_at = now() where id = $1 and account_id = $2', [id, accountId, status]);
    await recordAudit(t, { actor, entity: 'campaign', entityId: id, action: 'update', before: { status: before.status }, after: { status } });
  });
}

export function deleteCampaign(q: Sql, accountId: string, actor: Actor, id: string): Promise<void> {
  return q.tx(async (t) => {
    const before = await getCampaign(t, accountId, id);
    if (!before) throw new CampaignError('campanha não encontrada');
    await t.query('delete from campaigns where id = $1 and account_id = $2', [id, accountId]);
    await recordAudit(t, { actor, entity: 'campaign', entityId: id, action: 'delete', before: { slug: before.slug }, after: null });
  });
}

export interface CampaignStats {
  campaign_id: string;
  total: number;
  offer: number;
  safe: number;
  last24: number;
}

/** Cliques por campanha da conta (testes com `__v` ficam de fora). */
export function campaignStats(q: Sql, accountId: string): Promise<CampaignStats[]> {
  return q.query<CampaignStats>(
    `select c.campaign_id,
            count(*)::int as total,
            count(*) filter (where c.delivered = 'offer')::int as offer,
            count(*) filter (where c.delivered = 'safe')::int as safe,
            count(*) filter (where c.ts >= now() - interval '24 hours')::int as last24
       from clicks c
       join campaigns p on p.id = c.campaign_id
      where p.account_id = $1 and c.test = false
      group by c.campaign_id`,
    [accountId],
  );
}

export interface CampaignClickRow {
  id: number;
  ts: Date;
  verdict: string;
  delivered: string;
  code: string;
  shadow: boolean;
  test: boolean;
  country: string | null;
  asn: number | null;
  as_org: string | null;
  ua: string | null;
  referer: string | null;
  search: string | null;
  fp: string | null;
  rcid: string | null;
}

/** Últimos cliques de uma campanha da conta (mais recentes primeiro; testes aparecem marcados). */
export function campaignClicks(q: Sql, accountId: string, campaignId: string, limit = 50): Promise<CampaignClickRow[]> {
  const n = Math.min(500, Math.max(1, Math.trunc(limit)));
  return q.query<CampaignClickRow>(
    `select c.id, c.ts, c.verdict, c.delivered, c.code, c.shadow, c.test, c.country, c.asn, c.as_org, c.ua,
            c.referer, c.search, c.fp, c.rcid
       from clicks c
       join campaigns p on p.id = c.campaign_id
      where p.account_id = $1 and c.campaign_id = $2
      order by c.ts desc, c.id desc
      limit $3`,
    [accountId, campaignId, n],
  );
}

export interface CampaignDailyRow {
  /** dia no horário de Brasília, formato YYYY-MM-DD */
  day: string;
  total: number;
  offer: number;
  safe: number;
}

/** Cliques por dia (horário de Brasília) nos últimos `days` dias, sem testes. */
export function campaignDaily(q: Sql, accountId: string, campaignId: string, days = 7): Promise<CampaignDailyRow[]> {
  const n = Math.min(90, Math.max(1, Math.trunc(days)));
  return q.query<CampaignDailyRow>(
    `select to_char(c.ts at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as day,
            count(*)::int as total,
            count(*) filter (where c.delivered = 'offer')::int as offer,
            count(*) filter (where c.delivered = 'safe')::int as safe
       from clicks c
       join campaigns p on p.id = c.campaign_id
      where p.account_id = $1 and c.campaign_id = $2 and c.test = false
        and c.ts >= now() - make_interval(days => $3)
      group by 1
      order by 1`,
    [accountId, campaignId, n],
  );
}

export interface CampaignCodeRow {
  delivered: string;
  code: string;
  total: number;
}

/** Quantos cliques cada motivo de decisão gerou (sem testes), do maior para o menor. */
export function campaignCodes(q: Sql, accountId: string, campaignId: string): Promise<CampaignCodeRow[]> {
  return q.query<CampaignCodeRow>(
    `select c.delivered, c.code, count(*)::int as total
       from clicks c
       join campaigns p on p.id = c.campaign_id
      where p.account_id = $1 and c.campaign_id = $2 and c.test = false
      group by c.delivered, c.code
      order by total desc, c.code`,
    [accountId, campaignId],
  );
}

/** Copia uma campanha como rascunho, com apelido novo (`-copia`, `-copia-2`...). */
export async function duplicateCampaign(q: Sql, accountId: string, actor: Actor, id: string): Promise<{ id: string; slug: string }> {
  const c = await getCampaign(q, accountId, id);
  if (!c) throw new CampaignError('campanha não encontrada');
  const base = `${c.slug}-copia`.slice(0, 40).replace(/-+$/, '');
  let slug = base;
  for (let n = 2; n < 100; n++) {
    if (!(await getCampaignBySlug(q, slug))) break;
    const suffix = `-${n}`;
    slug = `${base.slice(0, 40 - suffix.length)}${suffix}`;
  }
  if (await getCampaignBySlug(q, slug)) throw new CampaignError('não foi possível gerar um apelido livre para a cópia');
  const newId = await createCampaign(q, accountId, actor, {
    name: `${c.name} (cópia)`,
    slug,
    platform: c.platform as CampaignInput['platform'],
    offerUrl: c.offer_url,
    safeUrl: c.safe_url,
    safeFallback: c.safe_fallback,
    domainId: c.domain_id,
    shadow: c.shadow,
    challenge: c.challenge,
    splitPct: c.split_pct,
    filters: c.filters,
    cloneGuard: c.clone_guard,
  });
  return { id: newId, slug };
}

/** Corpo publicado no KV, na forma que `parseCampaign` do edge espera. */
export interface CampaignBody {
  id: string;
  accountId: string;
  slug: string;
  version: string;
  status: string;
  offerUrl: string;
  safeUrl: string;
  safeFallback: string | null;
  shadow: boolean;
  challenge: boolean;
  splitPct: number;
  blockedIps: string[];
  blockedAsns: number[];
  blockedUas: string[];
  filters: Record<string, unknown>;
  cloneGuard: Record<string, unknown>;
  cloneSecret: string;
}

/**
 * Campanhas que precisam ir para o KV: as não arquivadas. Inclui as pausadas de propósito —
 * o edge precisa saber que estão pausadas para mandar a safe em vez de 404.
 */
export async function campaignBodies(q: Sql, accountId: string): Promise<CampaignBody[]> {
  const [rows, acc] = await Promise.all([
    q.query<CampaignRow>("select * from campaigns where account_id = $1 and status <> 'archived'", [accountId]),
    q.query<{ clone_secret: string }>('select clone_secret from accounts where id = $1', [accountId]),
  ]);
  const secret = acc[0]?.clone_secret ?? '';
  return rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    slug: r.slug,
    version: `v${r.updated_at.getTime().toString(36)}`,
    status: r.status,
    offerUrl: r.offer_url,
    safeUrl: r.safe_url,
    safeFallback: r.safe_fallback,
    shadow: r.shadow,
    challenge: r.challenge,
    splitPct: r.split_pct,
    blockedIps: r.blocked_ips,
    blockedAsns: r.blocked_asns,
    blockedUas: r.blocked_uas,
    filters: r.filters,
    cloneGuard: r.clone_guard,
    cloneSecret: secret,
  }));
}
