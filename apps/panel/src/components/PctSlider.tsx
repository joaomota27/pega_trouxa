'use client';

import { useState } from 'react';

/** Slider 0-100 com o número ao lado; o valor vai no formulário como `name`. */
export function PctSlider({ name, initial, disabled }: { name: string; initial: number; disabled?: boolean }) {
  const [v, setV] = useState(initial);
  return (
    <div className="row" style={{ alignItems: 'center' }}>
      <div className="field" style={{ flex: 4 }}>
        <input type="range" min={0} max={100} step={1} value={v} disabled={disabled} onChange={(e) => setV(Number(e.target.value))} aria-label={name} />
      </div>
      <div className="field" style={{ flex: 1, minWidth: 90 }}>
        <input type="number" name={name} min={0} max={100} step={1} value={v} disabled={disabled} onChange={(e) => setV(Math.max(0, Math.min(100, Number(e.target.value))))} />
      </div>
    </div>
  );
}
