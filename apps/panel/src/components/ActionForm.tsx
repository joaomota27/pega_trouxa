'use client';

import { createContext, useActionState, useContext, useEffect, useRef, useTransition, type ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import type { ActionState } from '@/lib/form';

const PendingContext = createContext(false);

/**
 * Formulário ligado a uma server action; o resultado aparece logo abaixo.
 * O React 19 zera o formulário depois de QUALQUER action, inclusive quando ela falha, e quem erra
 * um valor perderia tudo. Por isso o envio é controlado: o formulário só é limpo em caso de sucesso.
 */
export function ActionForm({
  action,
  children,
  className,
  resetOnSuccess = true,
  onSuccess,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  children: ReactNode;
  className?: string;
  resetOnSuccess?: boolean;
  /** para formulários com estado próprio (React não zera o que ele controla): chamado após o sucesso */
  onSuccess?: () => void;
}) {
  const [state, formAction] = useActionState(action, null);
  const [pending, start] = useTransition();
  const ref = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok && resetOnSuccess) ref.current?.reset();
    if (state?.ok) onSuccess?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, resetOnSuccess]);

  return (
    <form
      ref={ref}
      className={className}
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        start(() => formAction(fd));
      }}
    >
      <PendingContext.Provider value={pending}>{children}</PendingContext.Provider>
      {state && (
        <p role="status" className={`status ${state.ok ? 'ok' : 'err'}`}>
          {state.message}
        </p>
      )}
    </form>
  );
}

export function SubmitButton({
  children,
  variant = 'primary',
  confirm,
  small,
}: {
  children: ReactNode;
  variant?: 'primary' | 'danger' | 'plain';
  confirm?: string;
  small?: boolean;
}) {
  // ActionForm informa o pending pelo contexto; formulários com action nativa, pelo useFormStatus
  const fromCtx = useContext(PendingContext);
  const fromForm = useFormStatus().pending;
  const pending = fromCtx || fromForm;
  return (
    <button
      type="submit"
      className={`${variant === 'plain' ? '' : variant} ${small ? 'small' : ''}`}
      disabled={pending}
      onClick={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {pending ? 'Aguarde…' : children}
    </button>
  );
}
