'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { SubmitButton } from '@/components/ActionForm';
import { enrollAction, type EnrollState } from '../actions';

export function Enroll({ qrSvg, secret, finished }: { qrSvg: string; secret: string; finished?: boolean }) {
  const [state, formAction] = useActionState<EnrollState | null, FormData>(enrollAction, null);
  if (state?.ok && state.codes) {
    return (
      <>
        <h1>2FA ativado</h1>
        <p className="muted">Guarde estes códigos de recuperação num lugar seguro. Cada um vale uma vez e esta é a única vez que aparecem.</p>
        <div className="codes">
          {state.codes.map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
        <Link href="/" className="btn primary" style={{ display: 'inline-block' }}>
          Já guardei, continuar
        </Link>
      </>
    );
  }
  if (finished) {
    return (
      <>
        <h1>2FA já está ativo</h1>
        <p className="muted">Esta conta já usa verificação em duas etapas.</p>
        <Link href="/" className="btn primary" style={{ display: 'inline-block' }}>Ir para o painel</Link>
      </>
    );
  }
  return (
    <>
      <h1>Ativar verificação em duas etapas</h1>
      <p className="muted">Escaneie o QR code no app autenticador (Google Authenticator, 1Password, Authy) e digite o código gerado.</p>
      <div className="qr" dangerouslySetInnerHTML={{ __html: qrSvg }} />
      <p className="hint">
        Sem câmera? Chave manual: <code>{secret}</code>
      </p>
      <form action={formAction}>
        <div className="field" style={{ marginTop: 12 }}>
          <label htmlFor="code">Código de 6 dígitos</label>
          <input id="code" name="code" type="text" inputMode="numeric" autoComplete="one-time-code" required spellCheck={false} />
        </div>
        <SubmitButton>Ativar</SubmitButton>
        {state && !state.ok && <p role="status" className="status err">{state.message}</p>}
      </form>
    </>
  );
}
