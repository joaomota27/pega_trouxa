import type { NormalizedClient } from './normalize';

export type SignalName =
  | 'asn_datacenter'
  | 'ua_automation'
  | 'hints_missing'
  | 'hints_inconsistent'
  | 'lang_missing'
  | 'headers_minimal'
  | 'webdriver'
  | 'no_plugins'
  | 'no_touch'
  | 'gpu_fail'
  | 'tz_mismatch'
  | 'lang_mismatch'
  | 'interaction'
  | 'subresources';

export type Weights = Record<SignalName, number>;

/** Pesos padrão; o painel sobrescreve parcialmente via config. */
export const DEFAULT_WEIGHTS: Readonly<Weights> = Object.freeze({
  asn_datacenter: 30,
  ua_automation: 70,
  hints_missing: 15,
  hints_inconsistent: 30,
  lang_missing: 10,
  headers_minimal: 20,
  webdriver: 60,
  no_plugins: 10,
  no_touch: 10,
  gpu_fail: 25,
  tz_mismatch: 15,
  lang_mismatch: 10,
  interaction: 20,
  subresources: 15,
});

/** Sondas do beacon de 3s (fase 2 do score). Campos ausentes = sem informação. */
export interface ClientProbe {
  webdriver?: boolean;
  plugins?: number;
  touch?: boolean;
  canvasOk?: boolean;
  webglOk?: boolean;
  audioOk?: boolean;
  fontsOk?: boolean;
  tz?: string;
  lang?: string;
  interacted?: boolean;
  subresources?: boolean;
}

export interface ScoreContext {
  headers: Readonly<Record<string, string>>;
  asn?: number | undefined;
  ipTimezone?: string | undefined;
  datacenterAsns: readonly number[];
}

export interface ScoreResult {
  /** 0-100 */
  score: number;
  /** contribuição de cada sinal, já ponderada (pode ser negativa) */
  signals: Partial<Record<SignalName, number>>;
  phase: 1 | 2;
}

function finish(signals: Partial<Record<SignalName, number>>, phase: 1 | 2): ScoreResult {
  let sum = 0;
  for (const v of Object.values(signals)) sum += v;
  return { score: Math.max(0, Math.min(100, Math.round(sum))), signals, phase };
}

function w(weights: Partial<Weights> | undefined, name: SignalName): number {
  return weights?.[name] ?? DEFAULT_WEIGHTS[name];
}

/** Fase 1: síncrona, só headers e IP. */
export function scorePhase1(
  c: NormalizedClient,
  ctx: ScoreContext,
  weights?: Partial<Weights>,
): ScoreResult {
  const s: Partial<Record<SignalName, number>> = {};
  const add = (n: SignalName, v: number) => {
    if (v !== 0) s[n] = Math.round(w(weights, n) * v * 100) / 100;
  };

  add('asn_datacenter', ctx.asn !== undefined && ctx.datacenterAsns.includes(ctx.asn) ? 1 : 0);
  add('ua_automation', c.automationUa ? 1 : 0);
  add('hints_missing', c.hintsExpected && !c.hints.present ? 1 : 0);
  add('hints_inconsistent', c.hints.present && !c.hintsConsistent ? 1 : 0);
  add('lang_missing', c.lang === '' ? 1 : 0);

  const h = ctx.headers;
  const missing = ['accept', 'accept-language', 'accept-encoding'].filter((k) => !h[k]).length;
  const browserLike = c.family !== 'other';
  add('headers_minimal', missing >= 2 ? 1 : browserLike && !h['sec-fetch-mode'] ? 0.5 : 0);

  return finish(s, 1);
}

/** Fase 2: o beacon rebaixa (interação humana) ou promove (sinais de automação). */
export function applyProbe(
  prev: ScoreResult,
  c: NormalizedClient,
  probe: ClientProbe,
  ctx: Pick<ScoreContext, 'ipTimezone'>,
  weights?: Partial<Weights>,
): ScoreResult {
  const s: Partial<Record<SignalName, number>> = { ...prev.signals };
  const add = (n: SignalName, v: number) => {
    if (v !== 0) s[n] = Math.round(w(weights, n) * v * 100) / 100;
  };
  const chromium = c.family === 'chrome' || c.family === 'edge' || c.family === 'opera';

  add('webdriver', probe.webdriver === true ? 1 : 0);
  add('no_plugins', probe.plugins === 0 && !c.mobile && chromium ? 1 : 0);
  add('no_touch', c.mobile && probe.touch === false ? 1 : 0);

  const gpu = [probe.canvasOk, probe.webglOk, probe.audioOk, probe.fontsOk].filter(
    (v): v is boolean => v !== undefined,
  );
  add('gpu_fail', gpu.length === 0 ? 0 : gpu.filter((v) => !v).length / gpu.length);

  add(
    'tz_mismatch',
    probe.tz && ctx.ipTimezone && probe.tz !== ctx.ipTimezone ? 1 : 0,
  );
  add(
    'lang_mismatch',
    probe.lang && c.lang && probe.lang.split('-')[0]?.toLowerCase() !== c.lang ? 1 : 0,
  );
  add('interaction', probe.interacted === true ? -1 : probe.interacted === false ? 1 : 0);
  add('subresources', probe.subresources === true ? -1 : probe.subresources === false ? 1 : 0);

  return finish(s, 2);
}
