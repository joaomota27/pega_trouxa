'use server';

import { addDomain, removeDomain, setDomainSafeUrl, setDomainEnabled, updateSettings } from '@desvio/db';
import { revalidatePath } from 'next/cache';
import { ensureRoute, removeRoute } from '@/lib/cf-routes';
import { checkDecoy } from '@/lib/decoy-check';
import { sql } from '@/lib/db';
import { env } from '@/lib/env';
import { done, fail, messageOf, num, str, type ActionState } from '@/lib/form';
import { actorOf, requireAdmin } from '@/lib/session';

const refresh = () => revalidatePath('/', 'layout');

export async function addDomainAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const d = await addDomain(sql(), actorOf(user), str(fd, 'host'), str(fd, 'label') || undefined, str(fd, 'kind') === 'safe' ? 'safe' : 'own');
    refresh();
    const target = env.routes();
    if (!target) return done(`${d.host} adicionado. A ligação automática com a Cloudflare não está configurada (CF_API_TOKEN): crie a rota por lá. Depois clique em Publicar.`);
    const route = await ensureRoute(target, d.host);
    return route.ok
      ? done(`${d.host} adicionado e ligado ao sistema (${route.note}). Agora clique em Publicar.`)
      : fail(`${d.host} foi cadastrado, mas NÃO foi ligado à Cloudflare: ${route.error}. Só dá para ligar sites cujo DNS está na SUA conta Cloudflare. Se o site é seu e está em outro lugar, use só o código do passo 3 (ele funciona em qualquer site). Se não é seu, remova.`);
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
    const host = str(fd, 'host');
    await removeDomain(sql(), actorOf(user), host);
    refresh();
    const target = env.routes();
    if (!target) return done('Removido. Sem CF_API_TOKEN: apague a rota na Cloudflare à mão.');
    const route = await removeRoute(target, host);
    return route.ok ? done(`Removido (${route.note}).`) : fail(`Removido do painel, mas a rota continua na Cloudflare: ${route.error}`);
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
    const patch = { snippetCurrentVersion: num(fd, 'snippetCurrentVersion'), snippetMinVersion: num(fd, 'snippetMinVersion') };
    if (patch.snippetMinVersion > patch.snippetCurrentVersion) return fail('A versão mínima não pode passar da atual.');
    const changed = await updateSettings(sql(), actorOf(user), patch);
    refresh();
    return done(changed.length ? 'Salvo. Publique para valer.' : 'Nada mudou.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

/** Grava a página sem preço do domínio depois de conferir que abre e que NÃO é igual à completa. Vazio limpa. */
export async function saveSafeUrlAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const host = str(fd, 'host');
    const url = str(fd, 'safeUrl');
    if (url === '') {
      await setDomainSafeUrl(sql(), actorOf(user), host, null);
      refresh();
      return done('Página sem preço removida. Em REDUZIDA vale a versão por parâmetro, se houver.');
    }
    const c = await checkDecoy(`https://${host}/`, url);
    if (!c.ok) return fail(c.error);
    await setDomainSafeUrl(sql(), actorOf(user), host, url);
    refresh();
    return done(c.warning ? `Salva. ${c.warning}` : 'Página sem preço salva. Clique em Publicar para valer no ar.');
  } catch (e) {
    return fail(messageOf(e));
  }
}
