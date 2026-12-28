export interface CloneGuard {
  mode: 'off' | 'beacon' | 'redirect';
  target: 'backend' | 'safe' | 'url';
  url?: string;
  pct: number;
  firstHit: boolean;
  hourlyCap: number;
  paused: boolean;
}

export interface CloneCtx {
  /** host que serviu a página */
  host: string;
  /** host é seu (não é clone) */
  isOwn: boolean;
  /** já houve um beacon deste fp neste host (retorno) */
  returning: boolean;
  /** saltos do sistema já feitos */
  dvr: number;
  /** 0-99, sorteado pelo chamador para o replay ser fiel */
  rnd: number;
  /** beacons já contados nesta hora para este par campanha+host, incluindo este */
  capCount: number;
}

export type CloneAction = 'stay' | 'redirect';

export type CloneCode =
  | 'not_clone'
  | 'guard_off'
  | 'paused'
  | 'hops'
  | 'no_target'
  | 'first_hit_hold'
  | 'bucket_out'
  | 'hourly_cap'
  | 'hit';

/** Com dois saltos feitos, o guard para: impede pingue-pongue com o backend. */
export const MAX_CLONE_HOPS = 2;

/**
 * Decisão pura do guard de clone. Só é chamada quando a página está servida de um host que não é seu.
 * O teto é por par campanha+host: um clone faminto não come a cota dos outros.
 * `capCount` já conta a requisição atual, então o limiar é estrito (>).
 */
export function decideCloneGuard(
  ctx: CloneCtx,
  guard: CloneGuard,
  hasTarget: boolean,
): { action: CloneAction; code: CloneCode } {
  if (ctx.isOwn) return { action: 'stay', code: 'not_clone' };
  if (guard.mode === 'off') return { action: 'stay', code: 'guard_off' };
  if (guard.mode === 'beacon') return { action: 'stay', code: 'hit' };
  if (guard.paused) return { action: 'stay', code: 'paused' };
  if (ctx.dvr >= MAX_CLONE_HOPS) return { action: 'stay', code: 'hops' };
  if (!hasTarget) return { action: 'stay', code: 'no_target' };
  if (!ctx.returning && !guard.firstHit) return { action: 'stay', code: 'first_hit_hold' };
  if (ctx.rnd >= guard.pct) return { action: 'stay', code: 'bucket_out' };
  if (ctx.capCount > guard.hourlyCap) return { action: 'stay', code: 'hourly_cap' };
  return { action: 'redirect', code: 'hit' };
}

/**
 * Fingerprint de visitante do clone: UA + idioma + plataforma + fuso, com FNV-1a duplo.
 * Estável por aparelho e independente do domínio do clone, então dois clones do mesmo
 * visitante contam como o mesmo retorno. Heurística, não identidade.
 */
export function cloneFp(parts: { ua: string; lang: string; platform: string; tz: string }): string {
  const raw = [parts.ua, parts.lang, parts.platform, parts.tz].join('|');
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 + ch, 0x85ebca6b) ^ (h2 >>> 13);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}
