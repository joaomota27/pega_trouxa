import { PROPAGATED_PARAMS } from './params';

/**
 * Recuperação de clone. Dois hashes distintos, nunca misturar:
 *  - fingerprint de SERVIDOR (fingerprint.ts): autoridade do ledger.
 *  - bucket de CLIENTE (aqui): UA + tz + screen, calculado só no snippet do clone.
 */

/** djb2-xor idêntico ao do snippet (lock.ts). Qualquer mudança aqui quebra o replay. */
export function snippetHash(s: string): string {
  let x = 5381;
  for (let i = 0; i < s.length; i++) x = ((x * 33) ^ s.charCodeAt(i)) >>> 0;
  return x.toString(36);
}

/** Bucket 0-99 calculado no cliente: parseInt(h(ua + tz + screen.width), 36) % 100. */
export function clientBucket(ua: string, tz: string, sw: number | string): number {
  return parseInt(snippetHash(ua + tz + String(sw)), 36) % 100;
}

/** O snippet encaminha quando b < pct. */
export function snippetDecision(b: number, pct: number): boolean {
  return b < pct;
}

/** minúscula, sem porta, sem ponto final, sem "www." */
export function normalizeHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/\.$/, '')
    .replace(/^www\./, '');
}

/** Host próprio = igual a um domínio da lista ou subdomínio dele, após normalizar os dois lados. */
export function isOwnHost(host: string, own: readonly string[]): boolean {
  const h = normalizeHost(host);
  return own.some((d) => {
    const o = normalizeHost(d);
    return o !== '' && (h === o || h.endsWith('.' + o));
  });
}

/** Contrato do POST /o (text/plain, 204). `fp` do corpo é ignorado: o servidor calcula o seu. */
export interface BeaconV1 {
  v: number;
  host: string;
  fp?: string;
  /** bucket de cliente 0-99 */
  b: number;
  /** decisão local reportada: REDIRECT efetivo = retorno E bucket abaixo do PCT (`r && b < PCT`).
   *  Primeiro hit é sempre 0. Em v<=3 antigo era só `b < PCT`: ver beaconConsistent. */
  d: 0 | 1;
  /** 1 = o marcador "visto" já existia (retorno); só então o snippet redireciona */
  r?: 0 | 1;
  tz: string;
  sw: number;
  /** id do clique recuperado, gerado no snippet; mesmo valor do redirect. Junta beacon e destino.
   *  Ausente em beacon stale: snippet antigo não se junta por rc. */
  rc?: string;
  /** snippet mais antigo que `currentVersion`: aceito para o inventário de clones, sem junção por rc */
  stale: boolean;
  /** atribuição JÁ FILTRADA pelo snippet (cinco parâmetros + rcid), como query string */
  atr: string;
}

export type BeaconParse =
  | { ok: true; beacon: BeaconV1 }
  | { ok: false; reason: string };

export interface BeaconRules {
  /** versões < minVersion estão revogadas (snippet ativamente prejudicial): beacon rejeitado */
  minVersion: number;
  /** versões entre minVersion e currentVersion são aceitas como `stale`. Omitido = sem stale */
  currentVersion?: number;
  /** domínios próprios: beacon com host próprio é lixo */
  ownHosts: readonly string[];
  /** domínios de página segura: beacon com host safe é lixo, como o próprio */
  safeHosts?: readonly string[];
}

/** Formato ÚNICO de rcid, do snippet e do edge: `rc_` + instante base36 + hash base36. */
export const RCID_RE = /^rc_[0-9a-z]{3,40}$/;
const RC_RE = RCID_RE;

/**
 * rcid do edge (ENCAMINHAR). Puro e determinístico (o replay reexecuta `decide`): instante da
 * requisição + hash djb2 do requestId, ambos em base36, como o snippet faz com Math.random().
 * Nunca derivar do cf-ray cru: maiúscula e hífen não passam em RCID_RE.
 */
export function makeRcid(ts: number, seed: string): string {
  return 'rc_' + Math.trunc(ts).toString(36) + snippetHash(seed);
}

/** rcid válido da query (`?a=b&rcid=…` ou sem "?"), ou null. Valor fora do formato é ignorado. */
export function rcidFromSearch(search: string): string | null {
  const v = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('rcid');
  return v !== null && RCID_RE.test(v) ? v : null;
}

/** O host da requisição é o host do destino de recuperação (comparação normalizada, host exato). */
export function isRecoveryHost(host: string, recoveryUrl: string): boolean {
  try {
    return normalizeHost(host) === normalizeHost(new URL(recoveryUrl).hostname);
  } catch {
    return false;
  }
}

export function parseBeacon(text: string, rules: BeaconRules): BeaconParse {
  if (text.length > 2048) return { ok: false, reason: 'too_large' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'bad_json' };
  }
  if (typeof raw !== 'object' || raw === null) return { ok: false, reason: 'bad_shape' };
  const o = raw as Record<string, unknown>;

  const v = o['v'];
  if (typeof v !== 'number' || !Number.isInteger(v)) return { ok: false, reason: 'bad_v' };
  if (v < rules.minVersion) return { ok: false, reason: 'revoked' };

  const host = o['host'];
  if (typeof host !== 'string' || host === '' || host.length > 253) return { ok: false, reason: 'bad_host' };
  if (isOwnHost(host, rules.ownHosts)) return { ok: false, reason: 'own_host' };
  if (isOwnHost(host, rules.safeHosts ?? [])) return { ok: false, reason: 'safe_host' };

  const b = o['b'];
  if (typeof b !== 'number' || !Number.isInteger(b) || b < 0 || b > 99) return { ok: false, reason: 'bad_b' };
  const d = o['d'];
  if (d !== 0 && d !== 1) return { ok: false, reason: 'bad_d' };

  const tz = typeof o['tz'] === 'string' ? o['tz'].slice(0, 64) : '';
  const swRaw = o['sw'];
  const sw = typeof swRaw === 'number' && Number.isFinite(swRaw) ? Math.trunc(swRaw) : 0;
  const atr = typeof o['atr'] === 'string' ? o['atr'].slice(0, 1024) : '';
  const stale = rules.currentVersion !== undefined && v < rules.currentVersion;
  // Snippet stale não participa da junção por rc: o campo é ignorado, nem validado.
  const rcRaw = stale ? undefined : o['rc'];
  if (rcRaw !== undefined && !(typeof rcRaw === 'string' && RC_RE.test(rcRaw))) {
    return { ok: false, reason: 'bad_rc' };
  }
  const fp = typeof o['fp'] === 'string' ? o['fp'].slice(0, 64) : undefined;

  const beacon: BeaconV1 = { v, host, b, d, tz, sw, atr, stale };
  if (o['r'] === 0 || o['r'] === 1) beacon.r = o['r'];
  if (typeof rcRaw === 'string') beacon.rc = rcRaw;
  if (fp !== undefined) beacon.fp = fp;
  return { ok: true, beacon };
}

/**
 * Para replay e auditoria: o `d` reportado bate com o percentual configurado?
 * `d` = redirect efetivo = `r && b < PCT`. Sem `r` no corpo não dá para afirmar retorno:
 * cai no critério antigo (só o bucket).
 */
export function beaconConsistent(beacon: BeaconV1, pct: number): boolean {
  const below = snippetDecision(beacon.b, pct);
  const expected = beacon.r === undefined ? below : beacon.r === 1 && below;
  return beacon.d === (expected ? 1 : 0);
}

/**
 * `atr` do beacon → objeto com os cinco parâmetros de campanha (jsonb no banco, nunca texto
 * livre). Qualquer outra chave é descartada, inclusive o rcid (já vai em `rc`).
 */
export function parseAttribution(atr: string): Record<string, string> {
  const out: Record<string, string> = {};
  const p = new URLSearchParams(atr.startsWith('?') ? atr.slice(1) : atr);
  for (const k of PROPAGATED_PARAMS) {
    const v = p.get(k);
    if (v !== null) out[k] = v.slice(0, 256);
  }
  return out;
}
