'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const groups = (admin: boolean): Array<{ title?: string; items: Array<{ href: string; label: string }> }> => [
  { items: [{ href: '/', label: 'Visão geral' }] },
  {
    title: 'Operação',
    items: [
      { href: '/alocacao', label: 'Alocação' },
      { href: '/log', label: 'Log ao vivo' },
      { href: '/regras', label: 'Regras' },
    ],
  },
  {
    title: 'Configuração',
    items: [
      { href: '/dominios', label: 'Domínios e snippet' },
      { href: '/agentes', label: 'Agentes' },
      { href: '/config', label: 'Config' },
      { href: '/publicar', label: 'Publicar' },
      { href: '/auditoria', label: 'Auditoria' },
      ...(admin ? [{ href: '/usuarios', label: 'Usuários' }] : []),
    ],
  },
];

export function Nav({ admin }: { admin: boolean }) {
  const path = usePathname();
  const active = (href: string) => (href === '/' ? path === '/' : path === href || path.startsWith(href + '/'));
  return (
    <nav className="nav" aria-label="Principal">
      {groups(admin).map((g, i) => (
        <div key={i}>
          {g.title && <small>{g.title}</small>}
          {g.items.map((it) => (
            <Link key={it.href} href={it.href} aria-current={active(it.href) ? 'page' : undefined}>
              {it.label}
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}
