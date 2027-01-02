'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { logoutAction } from '@/app/login/actions';
import { Nav, navTitleFor } from './Nav';

/**
 * Menu do painel: barra lateral no computador e botão "Menu" no celular.
 * Ao trocar de página fecha sozinho, para o conteúdo aparecer inteiro.
 */
export function AppMenu({ admin, email }: { admin: boolean; email: string }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  useEffect(() => {
    setOpen(false);
  }, [path]);
  return (
    <>
      <header className="topbar">
        <Link href="/" className="brand" aria-label="Ir para o início">
          <i /> DESVIO
        </Link>
        <span className="topbar-title" aria-current="page">{navTitleFor(path, admin)}</span>
        <button
          type="button"
          className="menu-toggle"
          aria-expanded={open}
          aria-controls="side-menu"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? 'Fechar' : 'Menu'}
        </button>
      </header>
      <aside id="side-menu" className={`side${open ? ' open' : ''}`}>
        <div className="brand side-brand">
          <i /> DESVIO
        </div>
        <Nav admin={admin} />
        <div className="who">
          <b title={email}>{email}</b>
          {admin ? 'administrador' : 'somente leitura'} · <Link href="/conta">Conta</Link>
          <form action={logoutAction} style={{ marginTop: 8 }}>
            <button className="small" type="submit">Sair</button>
          </form>
        </div>
      </aside>
    </>
  );
}
