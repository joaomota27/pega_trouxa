/** Resultado de uma server action, mostrado no próprio formulário. */
export type ActionState = { ok: boolean; message: string } | null;

/** Resultado sempre presente (o que done/fail devolvem). */
export type ActionResult = NonNullable<ActionState>;

export const done = (message: string): ActionResult => ({ ok: true, message });
export const fail = (message: string): ActionResult => ({ ok: false, message });

export function str(fd: FormData, name: string): string {
  const v = fd.get(name);
  return typeof v === 'string' ? v.trim() : '';
}

export function num(fd: FormData, name: string): number {
  const raw = str(fd, name).replace(',', '.');
  return raw === '' ? Number.NaN : Number(raw);
}

/** "16509, 14618\n8075" → [16509, 14618, 8075]. Lança com o item ruim. */
export function intList(raw: string): number[] {
  return raw
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map((x) => {
      if (!/^\d+$/.test(x)) throw new Error(`"${x}" não é um número de ASN`);
      return Number(x);
    });
}

export function textList(raw: string): string[] {
  return raw.split(/[\s,;]+/).filter(Boolean);
}

export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : 'erro inesperado');
