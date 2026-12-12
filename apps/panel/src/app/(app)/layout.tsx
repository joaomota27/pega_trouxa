import Link from 'next/link';
import type { ReactNode } from 'react';
import { pendingChanges } from '@desvio/db';
import { Nav } from '@/components/Nav';
import { logoutAction } from '@/app/login/actions';
import { sql } from '@/lib/db';
import { requireSessionUser } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: ReactNode }) {
  // Sem redirecionar por senha temporária: a página de conta mora neste layout. Cada página chama requireUser().
  const user = await requireSessionUser();
  const pending = await pendingChanges(sql());
  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">
          <i /> DESVIO
        </div>
        <Nav admin={user.role === 'admin'} />
        <div className="who">
          <b title={user.email}>{user.email}</b>
          {user.role === 'admin' ? 'administrador' : 'somente leitura'} · <Link href="/conta">Conta</Link>
          <form action={logoutAction} style={{ marginTop: 8 }}>
            <button className="small" type="submit">Sair</button>
          </form>
        </div>
      </aside>
      <main className="main">
        {!user.mustChangePassword && pending.pending && !pending.error && (
          <div className="banner">
            <span>
              Há {pending.diff.length} alteração(ões) de configuração ainda <b>não publicadas</b>: o edge segue com a versão anterior.
            </span>
            <Link href="/publicar">Revisar e publicar</Link>
          </div>
        )}
        {children}
      </main>
    </div>
  );
}
