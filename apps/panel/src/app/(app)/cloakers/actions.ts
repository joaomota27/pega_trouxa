'use server';

import { revalidatePath } from 'next/cache';
import {
  createCampaign,
  deleteCampaign,
  duplicateCampaign,
  publishCampaigns,
  setStatus,
  updateCampaign,
  type CampaignInput,
  type Sql,
} from '@desvio/db';
import { accountIdOf } from '@/lib/account';
import { ensureRoute } from '@/lib/cf-routes';
import { sql } from '@/lib/db';
import { env } from '@/lib/env';
import { done, fail, messageOf, str, type ActionState, type ActionResult } from '@/lib/form';
import { deleteCampaign as kvDelete, pushCampaign, type KvTarget } from '@/lib/kv';
import { actorOf, requireAdmin } from '@/lib/session';

const refresh = () => revalidatePath('/cloakers');

function kvTarget(): KvTarget | null {
  return env.kv();
}

/** Lê o formulário de campanha. Campos com padrão seguro quando faltam. */
function read(fd: FormData): CampaignInput {
  const splitRaw = str(fd, 'splitPct');
  const splitPct = splitRaw === '' ? 0 : Number(splitRaw);
  const capRaw = str(fd, 'cloneCap');
  const clonePctRaw = str(fd, 'clonePct');
  const list = (name: string, upper: boolean): string[] =>
    str(fd, name)
      .split(/[\s,;]+/)
      .filter(Boolean)
      .map((s) => (upper ? s.toUpperCase() : s.toLowerCase()));
  const cloneGuard = {
    mode: str(fd, 'cloneMode') || 'off',
    target: str(fd, 'cloneTarget') || 'backend',
    url: str(fd, 'cloneUrl') || undefined,
    pct: Number.isNaN(Number(clonePctRaw)) || clonePctRaw === '' ? 40 : Number(clonePctRaw),
    firstHit: fd.get('cloneFirstHit') === 'on',
    hourlyCap: capRaw === '' ? 200 : Number(capRaw),
    paused: false,
  };
  return {
    name: str(fd, 'name'),
    slug: str(fd, 'slug').toLowerCase(),
    platform: (str(fd, 'platform') || 'meta') as CampaignInput['platform'],
    offerUrl: str(fd, 'offerUrl'),
    safeUrl: str(fd, 'safeUrl'),
    safeFallback: str(fd, 'safeFallback') || null,
    domainId: str(fd, 'domainId') || null,
    shadow: fd.get('shadow') === 'on',
    challenge: fd.get('challenge') === 'on',
    splitPct,
    filters: {
      countries: { mode: str(fd, 'countriesMode') === 'block' ? 'block' : 'allow', list: list('countries', true) },
      languages: { mode: str(fd, 'languagesMode') === 'block' ? 'block' : 'allow', list: list('languages', false) },
      device: str(fd, 'device') || 'any',
      blockVpn: fd.get('blockVpn') === 'on',
      blockEmulated: fd.get('blockEmulated') === 'on',
      blockSpyTools: fd.get('blockSpyTools') === 'on',
      blockReferer: fd.get('blockReferer') === 'on',
      blockBots: true,
      onlyAds: fd.get('onlyAds') === 'on',
    },
    cloneGuard,
  };
}

/** Garante a rota do domínio no edge (idempotente). Devolve aviso ou string vazia. */
async function ensureDomainRoute(q: Sql, domainId: string | null): Promise<string> {
  if (!domainId) return '';
  const target = env.routes();
  if (!target) return '';
  const [d] = await q.query<{ host: string }>('select host from domains where id = $1', [domainId]);
  if (!d) return '';
  const r = await ensureRoute(target, d.host);
  return r.ok ? '' : ` Atenção: o domínio ${d.host} não está ligado ao edge (${r.error}).`;
}

/** Publica uma campanha no KV e devolve o link do anúncio + aviso de erro, se houver. */
type Result = ActionResult;

async function publishOne(q: Sql, accountId: string, id: string, prefix: string): Promise<Result> {
  const bodies = await publishCampaigns(q, accountId);
  const body = bodies.find((b) => b.id === id);
  if (!body) return done(`${prefix} (campanha arquivada: não vai para o edge)`);
  const t = kvTarget();
  if (!t) {
    return fail(`${prefix} Mas NÃO foi para o edge: falta configurar o KV no painel (CF_ACCOUNT_ID, CF_KV_NAMESPACE_ID e CF_API_TOKEN).`);
  }
  const r = await pushCampaign(t, body);
  if (!r.ok) return fail(`${prefix} Mas NÃO foi para o edge: ${r.error}`);
  const [camp] = await q.query<{ host: string | null }>(
    'select d.host from campaigns c left join domains d on d.id = c.domain_id where c.id = $1',
    [id],
  );
  const host = camp?.host ?? null;
  if (body.status === 'draft') {
    return done(`${prefix} Salva no edge como rascunho: o link ainda manda para a página segura até você ativar.`);
  }
  return done(host ? `${prefix} Link do anúncio: https://${host}/go/${body.slug}` : `${prefix} Escolha um domínio na campanha para ter o link do anúncio.`);
}

export async function createCampaignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const q = sql();
    const accountId = await accountIdOf(q, user.id);
    const input = read(fd);
    const id = await createCampaign(q, accountId, actorOf(user), input);
    refresh();
    const warn = await ensureDomainRoute(q, input.domainId ?? null);
    const state = await publishOne(q, accountId, id, `Campanha "${input.name}" criada.${warn}`);
    return state.ok && warn ? fail(state.message) : state;
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function updateCampaignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const q = sql();
    const accountId = await accountIdOf(q, user.id);
    const id = str(fd, 'id');
    if (!id) return fail('campanha não informada');
    const input = read(fd);
    await updateCampaign(q, accountId, actorOf(user), id, input);
    refresh();
    const warn = await ensureDomainRoute(q, input.domainId ?? null);
    const state = await publishOne(q, accountId, id, `Campanha "${input.name}" atualizada.${warn}`);
    return state.ok && warn ? fail(state.message) : state;
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function toggleCampaignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const q = sql();
    const accountId = await accountIdOf(q, user.id);
    const id = str(fd, 'id');
    const next = str(fd, 'next') === 'active' ? 'active' : 'paused';
    if (!id) return fail('campanha não informada');
    await setStatus(q, accountId, actorOf(user), id, next);
    refresh();
    return publishOne(q, accountId, id, next === 'active' ? 'Campanha ativada.' : 'Campanha pausada (o link passa a mandar para a página segura).');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function republishCampaignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const q = sql();
    const accountId = await accountIdOf(q, user.id);
    const id = str(fd, 'id');
    if (!id) return fail('campanha não informada');
    refresh();
    return publishOne(q, accountId, id, 'Publicado no edge.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function duplicateCampaignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const q = sql();
    const accountId = await accountIdOf(q, user.id);
    const id = str(fd, 'id');
    if (!id) return fail('campanha não informada');
    const copy = await duplicateCampaign(q, accountId, actorOf(user), id);
    refresh();
    return publishOne(
      q,
      accountId,
      copy.id,
      `Cópia criada como rascunho: /go/${copy.slug}. Ajuste o que quiser e clique em Ativar.`,
    );
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function deleteCampaignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const q = sql();
    const accountId = await accountIdOf(q, user.id);
    const id = str(fd, 'id');
    const slug = str(fd, 'slug');
    if (!id) return fail('campanha não informada');
    await deleteCampaign(q, accountId, actorOf(user), id);
    const t = kvTarget();
    if (t && slug) {
      try {
        await kvDelete(t, slug);
      } catch {
        /* banco já apagou; o KV fica com chave órfã inofensiva */
      }
    }
    refresh();
    return done('Campanha excluída.');
  } catch (e) {
    return fail(messageOf(e));
  }
}
