import type { ReactNode } from 'react';

export function Badge({ kind, children }: { kind: string; children?: ReactNode }) {
  return <span className={`badge b-${kind}`}>{children ?? kind}</span>;
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="stat">
      <span>{label}</span>
      <b>{value}</b>
      {hint && <small>{hint}</small>}
    </div>
  );
}

export function PageHead({
  title,
  sub,
  eyebrow,
  children,
}: {
  title: string;
  sub?: string;
  eyebrow?: string;
  children?: ReactNode;
}) {
  return (
    <header className="head pagehead">
      <div className="head-text">
        {eyebrow && <span className="eyebrow">{eyebrow}</span>}
        <h1>{title}</h1>
        {sub && <p className="muted head-sub">{sub}</p>}
      </div>
      {children && <div className="head-actions">{children}</div>}
    </header>
  );
}

export const fmtInt = (n: number): string => n.toLocaleString('pt-BR');
export const fmtDate = (d: Date | string | number): string =>
  new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'America/Sao_Paulo' });

/** Explicação recolhível em português simples: aparece no topo da tela, aberta só quando `open`. */
export function Help({ title = 'Como funciona', open, children }: { title?: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="help" open={open}>
      <summary>{title}</summary>
      {children}
    </details>
  );
}
