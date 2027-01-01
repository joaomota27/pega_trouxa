'use server';

import { revalidatePath } from 'next/cache';
import { createCampaign, deleteCampaign, publishCampaigns, setStatus, updateCampaign, type CampaignInput, type Sql } from '@desvio/db';
import { sql } from '@/lib/db';
import { env } from '@/lib/env';
import { deleteCampaign as kvDelete, pushCampaign, type KvTarget } from '@/lib/kv';
import { actorOf, requireUser } from '@/lib/session';

export interface ActionState {
  error: string | null;
  link: string | null;
}

function target(): KvTarget {
  const k = env.kv();
  if (!k) throw new Error('KV não configurado no painel (CF_ACCOUNT_ID, CF_KV_NAMESPACE_ID, CF_API_TOKEN)');
  return k;
}

/** Conta do usuário logado e o autor para a auditoria. */
async function who(q: Sql): Promise<{ accountId: string; actor: ReturnType<typeof actorOf> }> {
  const user = await requireUser();
  const [row] = await q.query<{ account_id: string }>('select account_id from users where id = $1', [user.id]);
  if (!row) throw new Error('conta do usuário não encontrada');
  return { accountId: row.account_id, actor: actorOf(user) };
}

/** Publica uma campanha no KV. Devolve o link pronto quando o domínio já está verificado. */
async function publish(id: string): Promise<string | null> {
  const q = sql();
  const { accountId } = await who(q);
  const bodies = await publishCampaigns(q, accountId);
  const body = bodies.find((b) => b.id === id);
  if (!body) return null;
  const r = await pushCampaign(target(), body);
  if (!r.ok) throw new Error(r.error);
  const [d] = await q.query<{ host: string }>('select host from domains where id = (select domain_id from campaigns where id = $1)', [id]);
  return d?.host ? `https://${d.host}/go/${body.slug}` : null;
}

function read(fd: FormData): CampaignInput {
  return {
    name: String(fd.get('name') ?? ''),
    slug: String(fd.get('slug') ?? '').trim().toLowerCase(),
    platform: String(fd.get('platform') ?? 'meta') as CampaignInput['platform'],
    offerUrl: String(fd.get('offerUrl') ?? ''),
    safeUrl: String(fd.get('safeUrl') ?? ''),
    safeFallback: String(fd.get('safeFallback') ?? '') || null,
    domainId: String(fd.get('domainId') ?? '') || null,
    shadow: fd.get('shadow') === 'on',
    challenge: fd.get('challenge') === 'on',
    splitPct: Number(fd.get('splitPct') ?? 0),
    filters: {
      countries: { mode: 'allow', list: String(fd.get('countries') ?? '').split(',').map((s) => s.trim()).filter(Boolean) },
      languages: { mode: 'allow', list: String(fd.get('languages') ?? '').split(',').map((s) => s.trim()).filter(Boolean) },
      device: String(fd.get('device') ?? 'any'),
      blockVpn: fd.get('blockVpn') === 'on',
      blockEmulated: fd.get('blockEmulated') === 'on',
      blockSpyTools: fd.get('blockSpyTools') === 'on',
      blockReferer: fd.get('blockReferer') === 'on',
      blockBots: true,
    },
    cloneGuard: {
      mode: String(fd.get('cloneMode') ?? 'off'),
      target: String(fd.get('cloneTarget') ?? 'backend'),
      url: String(fd.get('cloneUrl') ?? '') || undefined,
      pct: Number(fd.get('clonePct') ?? 40),
      firstHit: fd.get('cloneFirstHit') === 'on',
      hourlyCap: Number(fd.get('cloneCap') ?? 200),
      paused: false,
    },
  };
}

export async function createAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const q = sql();
    const { accountId, actor } = await who(q);
    const id = await createCampaign(q, accountId, actor, read(fd));
    const link = await publish(id);
    revalidatePath('/cloakers');
    return { error: null, link };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), link: null };
  }
}

export async function updateAction(id: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const q = sql();
    const { accountId, actor } = await who(q);
    await updateCampaign(q, accountId, actor, id, read(fd));
    const link = await publish(id);
    revalidatePath('/cloakers');
    return { error: null, link };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), link: null };
  }
}

export async function toggleAction(id: string, next: 'active' | 'paused'): Promise<void> {
  const q = sql();
  const { accountId, actor } = await who(q);
  await setStatus(q, accountId, actor, id, next);
  await publish(id);
  revalidatePath('/cloakers');
}

export async function deleteAction(id: string, slug: string): Promise<void> {
  const q = sql();
  const { accountId, actor } = await who(q);
  await deleteCampaign(q, accountId, actor, id);
  await kvDelete(target(), slug);
  revalidatePath('/cloakers');
}
