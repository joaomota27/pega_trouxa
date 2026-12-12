'use server';

import { addDomain, removeDomain, setDomainEnabled, updateSettings } from '@desvio/db';
import { revalidatePath } from 'next/cache';
import { sql } from '@/lib/db';
import { done, fail, messageOf, num, str, type ActionState } from '@/lib/form';
import { actorOf, requireAdmin } from '@/lib/session';

const refresh = () => revalidatePath('/', 'layout');

export async function addDomainAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const d = await addDomain(sql(), actorOf(user), str(fd, 'host'), str(fd, 'label') || undefined);
    refresh();
    return done(`${d.host} adicionado. Publique para o edge reconhecê-lo.`);
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function toggleDomainAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await setDomainEnabled(sql(), actorOf(user), str(fd, 'host'), str(fd, 'enabled') === 'true');
    refresh();
    return done('Atualizado.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function removeDomainAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await removeDomain(sql(), actorOf(user), str(fd, 'host'));
    refresh();
    return done('Removido.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function saveRecoveryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const changed = await updateSettings(sql(), actorOf(user), { recoveryUrl: str(fd, 'recoveryUrl') });
    refresh();
    return done(changed.length ? 'Salvo. Publique para valer.' : 'Nada mudou.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function saveVariantAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  const param = str(fd, 'param');
  const value = str(fd, 'value');
  try {
    // os dois vazios = sem variante (regra REDUZIDA vira página completa)
    const variant = param === '' && value === '' ? null : { param, value };
    const changed = await updateSettings(sql(), actorOf(user), { variant });
    refresh();
    return done(changed.length ? 'Salvo. Publique para valer.' : 'Nada mudou.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function saveSnippetAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const patch = { snippetPct: num(fd, 'snippetPct'), snippetCurrentVersion: num(fd, 'snippetCurrentVersion'), snippetMinVersion: num(fd, 'snippetMinVersion') };
    if (patch.snippetMinVersion > patch.snippetCurrentVersion) return fail('A versão mínima não pode passar da atual.');
    const changed = await updateSettings(sql(), actorOf(user), patch);
    refresh();
    return done(changed.length ? 'Salvo. Publique para valer.' : 'Nada mudou.');
  } catch (e) {
    return fail(messageOf(e));
  }
}
