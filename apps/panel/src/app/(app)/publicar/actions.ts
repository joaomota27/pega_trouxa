'use server';

import { activeSnapshot, publishConfig } from '@desvio/db';
import { revalidatePath } from 'next/cache';
import { sql } from '@/lib/db';
import { env } from '@/lib/env';
import { done, fail, messageOf, type ActionState } from '@/lib/form';
import { pushSnapshot } from '@/lib/kv';
import { actorOf, requireAdmin } from '@/lib/session';

async function toKv(cfg: Parameters<typeof pushSnapshot>[1]): Promise<ActionState> {
  const kv = env.kv();
  if (!kv) return fail(`Versão ${cfg.version} gravada no banco, mas o KV não está configurado (CF_ACCOUNT_ID, CF_KV_NAMESPACE_ID, CF_API_TOKEN): o edge NÃO recebeu.`);
  const r = await pushSnapshot(kv, cfg);
  return r.ok ? done(`Versão ${cfg.version} publicada e conferida no KV.`) : fail(`Versão ${cfg.version} gravada no banco, mas o KV falhou: ${r.error}. Use "Reenviar ao KV".`);
}

export async function publishAction(): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const { cfg, changed } = await publishConfig(sql(), actorOf(user));
    revalidatePath('/', 'layout');
    if (!changed) return done('Nada novo para publicar: a versão ativa já é esta.');
    return await toKv(cfg);
  } catch (e) {
    return fail(messageOf(e));
  }
}

/** Empurra de novo a versão ATIVA (KV falhou ou foi limpo). */
export async function resendAction(): Promise<ActionState> {
  await requireAdmin();
  try {
    const cfg = await activeSnapshot(sql());
    if (!cfg) return fail('Ainda não há versão publicada.');
    return await toKv(cfg);
  } catch (e) {
    return fail(messageOf(e));
  }
}
