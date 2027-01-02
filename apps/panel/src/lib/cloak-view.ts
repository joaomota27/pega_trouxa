/** Como o painel mostra um clique do cloaker: aparelho, origem e dia (horário de Brasília). */

const TABLET_RE = /iPad|Tablet|PlayBook|Silk/i;
const MOBILE_RE = /Mobi|Android|iPhone|iPod|Windows Phone/i;

export function deviceLabel(ua: string | null | undefined): string {
  if (!ua) return '—';
  if (TABLET_RE.test(ua)) return 'Tablet';
  if (MOBILE_RE.test(ua)) return 'Celular';
  return 'Computador';
}

export function refererHost(referer: string | null | undefined): string {
  if (!referer) return '—';
  try {
    return new URL(referer).hostname.replace(/^www\./, '');
  } catch {
    return referer.slice(0, 40);
  }
}

const SP_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Dia em Brasília no formato YYYY-MM-DD. */
export const spDayKey = (d: Date | number): string => SP_DAY.format(new Date(d));

/** Últimos `n` dias em Brasília, do mais antigo para o mais novo. */
export function lastNDays(n: number, now: number = Date.now()): string[] {
  return Array.from({ length: n }, (_, i) => spDayKey(now - (n - 1 - i) * 86_400_000));
}

/** "2027-01-01" → "01/01". */
export function dayShort(key: string): string {
  const [, m, d] = key.split('-');
  return m && d ? `${d}/${m}` : key;
}
