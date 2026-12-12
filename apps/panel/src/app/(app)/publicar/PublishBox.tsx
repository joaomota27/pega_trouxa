'use client';

import { useEffect, useState } from 'react';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { publishAction } from './actions';

export interface DiffRow {
  path: string;
  before: string;
  after: string;
}

/**
 * Publicar com confirmação INLINE (sem window.confirm): o clique abre um bloco com o diff do que vai
 * para o edge, e o envio só acontece em "Sim, publicar agora". Com erro de construção (ex.: regra ativa
 * inválida) o botão fica desabilitado e o motivo aparece ao lado, sem depender de diálogo do navegador.
 */
export function PublishBox({
  diff,
  error,
  pending,
  activeVersion,
  nextVersion,
}: {
  diff: DiffRow[];
  error: string | null;
  pending: boolean;
  activeVersion: string | null;
  nextVersion: string | null;
}) {
  const [confirming, setConfirming] = useState(false);
  const blocked = error !== null;
  const nothing = !pending && !blocked;
  const shown = diff.slice(0, 30);
  // publicou (ou a config mudou por fora): não deixa a confirmação velha aberta com diff vazio
  useEffect(() => {
    if (!pending) setConfirming(false);
  }, [pending]);

  return (
    <ActionForm action={publishAction} resetOnSuccess={false}>
      <div className="row" style={{ alignItems: 'center', gap: 12 }}>
        <button
          type="button"
          className="primary"
          disabled={blocked || nothing || confirming}
          aria-describedby={blocked ? 'publish-blocked' : undefined}
          onClick={() => setConfirming(true)}
        >
          Publicar
        </button>
        {blocked && (
          <span id="publish-blocked" className="status err" role="alert">
            Não dá para publicar: {error}
          </span>
        )}
        {nothing && <span className="muted">Nada novo para publicar.</span>}
      </div>

      {confirming && !blocked && pending && (
        <div className="card" role="group" aria-label="Confirmar publicação" style={{ marginTop: 14 }}>
          <h2>Confira antes de colocar no ar</h2>
          <p className="muted">
            {diff.length} mudança(s) vão para o ar. Os visitantes passam a ver a nova configuração em poucos segundos.{' '}
            <span className="mono muted">({activeVersion ?? 'nada'} → {nextVersion ?? '?'})</span>
          </p>
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>O que mudou</th><th>Estava</th><th>Vai ficar</th></tr>
              </thead>
              <tbody>
                {shown.map((d) => (
                  <tr key={d.path}>
                    <td>{d.path}</td>
                    <td className="muted">{d.before}</td>
                    <td>{d.after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {diff.length > shown.length && <p className="muted">… e mais {diff.length - shown.length} mudança(s).</p>}
          <div className="row" style={{ marginTop: 12, gap: 10 }}>
            <SubmitButton>Sim, publicar agora</SubmitButton>
            <button type="button" onClick={() => setConfirming(false)}>Cancelar</button>
          </div>
        </div>
      )}
    </ActionForm>
  );
}
