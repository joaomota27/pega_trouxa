'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

type Item = { href: string; label: string; sub: string };
const groups = (admin: boolean): Array<{ title?: string; items: Item[] }> => [
  { items: [{ href: '/', label: 'Início', sub: 'Resumo e primeiros passos' }] },
  {
    title: 'Para começar',
    items: [
      { href: '/dominios', label: 'Meus sites e código', sub: 'Cadastrar sites e pegar o código' },
      { href: '/publicar', label: 'Publicar', sub: 'Colocar as mudanças no ar' },
    ],
  },
  {
    title: 'Controle do tráfego',
    items: [
      { href: '/cloakers', label: 'Campanhas (cloaker)', sub: 'Links de anúncio e página segura' },
      { href: '/alocacao', label: 'Quanto desviar', sub: 'Porcentagem de visitantes' },
      { href: '/regras', label: 'Regras especiais', sub: 'Casos que fogem do padrão' },
      { href: '/log', label: 'Visitas em tempo real', sub: 'O que está acontecendo agora' },
    ],
  },
  {
    title: 'Ajustes',
    items: [
      { href: '/agentes', label: 'Detecção de robôs', sub: 'Quem parece programa' },
      { href: '/config', label: 'Limites e isentos', sub: 'Tetos e quem nunca é desviado' },
      { href: '/auditoria', label: 'Histórico de mudanças', sub: 'Quem mudou o quê' },
      ...(admin ? [{ href: '/usuarios', label: 'Pessoas com acesso', sub: 'Quem entra no painel' }] : []),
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
              <small className="sub">{it.sub}</small>
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}
