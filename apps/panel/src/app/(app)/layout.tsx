import Link from 'next/link';
import type { ReactNode } from 'react';
import { pendingChanges } from '@desvio/db';
import { AppMenu } from '@/components/AppMenu';
import { sql } from '@/lib/db';
import { requireSessionUser } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: ReactNode }) {
  // Sem redirecionar por senha temporária: a página de conta mora neste layout. Cada página chama requireUser().
  const user = await requireSessionUser();
  const pending = await pendingChanges(sql());
  return (
    <div className="shell">
      <AppMenu admin={user.role === 'admin'} email={user.email} />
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
