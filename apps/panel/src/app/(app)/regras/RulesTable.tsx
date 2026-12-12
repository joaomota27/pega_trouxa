'use client';

import { useState, useTransition } from 'react';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Badge, fmtDate } from '@/components/ui';
import { activateAction, deleteRuleAction, dryRunAction, reorderAction } from './actions';

export interface RuleView {
  id: string;
  name: string;
  condition: string;
  action: string;
  status: 'draft' | 'dry_run' | 'active';
  dryRunMatched: number | null;
  dryRunAt: string | null;
}

/** Lista com arrastar-e-soltar nativo (HTML5). Ao soltar, grava a ordem; erro desfaz. */
export function RulesTable({ initial, editable }: { initial: RuleView[]; editable: boolean }) {
  const [rows, setRows] = useState(initial);
  // Estado derivado: quando o servidor re-renderiza com dados novos (dry-run, ativar, remover),
  // a lista local acompanha. useState(initial) sozinho ignoraria as props novas.
  const signature = JSON.stringify(initial);
  const [seen, setSeen] = useState(signature);
  if (signature !== seen) {
    setSeen(signature);
    setRows(initial);
  }
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [, start] = useTransition();

  /** Grava a nova ordem; se o servidor recusar, volta à anterior e mostra o motivo. */
  const persist = (next: RuleView[]) => {
    const before = rows;
    setRows(next);
    start(async () => {
      const r = await reorderAction(next.map((x) => x.id));
      if (!r?.ok) {
        setRows(before);
        setMsg(r?.message ?? 'Falha ao salvar a ordem.');
      } else setMsg(null);
    });
  };

  const drop = (targetId: string) => {
    if (!dragId || dragId === targetId) return;
    const from = rows.find((r) => r.id === dragId);
    if (!from) return;
    const next = rows.filter((r) => r.id !== dragId);
    next.splice(next.findIndex((r) => r.id === targetId), 0, from);
    persist(next);
  };

  /** Alternativa ao arrastar: teclado e touch (o drag HTML5 não funciona em tela de toque). */
  const move = (id: string, delta: -1 | 1) => {
    const i = rows.findIndex((r) => r.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= rows.length) return;
    const next = [...rows];
    [next[i], next[j]] = [next[j] as RuleView, next[i] as RuleView];
    persist(next);
  };

  if (rows.length === 0) return <p className="muted">Nenhuma regra ainda.</p>;
  return (
    <>
      {msg && <p className="status err">{msg}</p>}
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th /><th>#</th><th>Regra</th><th>Condição</th><th>Ação</th><th>Estado</th><th>Dry-run</th>{editable && <th />}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr
                key={r.id}
                draggable={editable}
                className={`${dragId === r.id ? 'dragging' : ''} ${overId === r.id && dragId !== r.id ? 'dropline' : ''}`}
                onDragStart={() => setDragId(r.id)}
                onDragOver={(e) => { e.preventDefault(); setOverId(r.id); }}
                onDragEnd={() => { setDragId(null); setOverId(null); }}
                onDrop={(e) => { e.preventDefault(); drop(r.id); setDragId(null); setOverId(null); }}
              >
                <td className="drag">
                  {editable && (
                    <>
                      <span title="Arraste para reordenar" aria-hidden>⋮⋮</span>
                      <button type="button" className="mv" aria-label={`Subir "${r.name}"`} disabled={i === 0} onClick={() => move(r.id, -1)}>↑</button>
                      <button type="button" className="mv" aria-label={`Descer "${r.name}"`} disabled={i === rows.length - 1} onClick={() => move(r.id, 1)}>↓</button>
                    </>
                  )}
                </td>
                <td>{i + 1}</td>
                <td><b>{r.name}</b></td>
                <td className="mono">{r.condition}</td>
                <td><Badge kind={r.action} /></td>
                <td><Badge kind={r.status}>{r.status === 'dry_run' ? 'dry-run feito' : r.status === 'active' ? 'ativa' : 'rascunho'}</Badge></td>
                <td className="muted">{r.dryRunAt ? `${r.dryRunMatched} casos · ${fmtDate(r.dryRunAt)}` : '—'}</td>
                {editable && (
                  <td>
                    <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                      <ActionForm action={dryRunAction}>
                        <input type="hidden" name="id" value={r.id} />
                        <SubmitButton variant="plain" small>Dry-run</SubmitButton>
                      </ActionForm>
                      {r.status !== 'active' && (
                        <ActionForm action={activateAction}>
                          <input type="hidden" name="id" value={r.id} />
                          <SubmitButton small>Ativar</SubmitButton>
                        </ActionForm>
                      )}
                      <ActionForm action={deleteRuleAction}>
                        <input type="hidden" name="id" value={r.id} />
                        <SubmitButton variant="danger" small confirm={`Remover a regra "${r.name}"?`}>Remover</SubmitButton>
                      </ActionForm>
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
