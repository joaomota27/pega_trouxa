'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

/** "Ao vivo": reexecuta a página no servidor a cada 3 s. O estado vive na URL (?live=1). */
export function LiveToggle() {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const live = params.get('live') === '1';

  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(id);
  }, [live, router]);

  const toggle = (on: boolean) => {
    const next = new URLSearchParams(params.toString());
    if (on) next.set('live', '1');
    else next.delete('live');
    router.replace(`${path}?${next.toString()}`);
  };

  return (
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: 0, color: live ? 'var(--ok)' : 'var(--muted)' }}>
      <input type="checkbox" checked={live} onChange={(e) => toggle(e.target.checked)} />
      {live ? 'Ao vivo (atualiza a cada 3 s)' : 'Ao vivo'}
    </label>
  );
}
