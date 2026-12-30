'use client';

import { useEffect, useState } from 'react';
import type { Board, DesignElement, DesignOp } from '@/lib/codesign/types';
import { chartElement, chartSpecOf, parseValue, type ChartKind, type ChartSpec } from './chart';

const FIELD = 'w-full rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 tabular-nums';
const KINDS: Array<{ id: ChartKind; label: string }> = [{ id: 'bars', label: 'Bars' }, { id: 'line', label: 'Line' }, { id: 'donut', label: 'Donut' }];

/**
 * The numbers of a chart, typed in a small grid of label and value. Each good change redraws the chart as one step; a value
 * that is not a number is refused beside its cell and not drawn.
 */
export function ChartGrid({ board, element, act }: { board: Board; element: DesignElement; act: (ops: DesignOp[], label: string, merge?: string) => void }) {
  const spec = chartSpecOf(element);
  const [drafts, setDrafts] = useState<string[]>(() => (spec ? spec.values.map(String) : []));
  const [problem, setProblem] = useState<Record<number, string>>({});
  const specKey = JSON.stringify(spec);
  // Shows the numbers the chart has, keeping what is typed while it still means the same number (such as "1." on the way to 1.5).
  useEffect(() => {
    if (!spec) return;
    setDrafts(spec.values.map((v, i) => (parseValue(drafts[i] ?? '') === v ? drafts[i]! : String(v))));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset when the chart's numbers change, not on every keystroke
  }, [specKey]);
  if (!spec) return null;

  const apply = (next: ChartSpec, label: string, merge: string) => {
    const at = { x: parseFloat(element.style.left ?? '0') || 0, y: parseFloat(element.style.top ?? '0') || 0 };
    act([{ op: 'replace', board: board.id, id: element.id, element: chartElement(element.id, next, at) }], label, merge);
  };

  return (
    <section aria-label="Chart values" className="flex flex-wrap items-start gap-4 border-b border-ink-800 bg-ink-900 px-3 py-2">
      <fieldset className="flex items-center gap-1">
        <legend className="mr-2 text-xs text-ink-300">Chart</legend>
        {KINDS.map((k) => (
          <button key={k.id} type="button" aria-pressed={spec.kind === k.id} onClick={() => apply({ ...spec, kind: k.id }, `Changed the chart to ${k.label.toLowerCase()}`, `chart-kind-${element.id}`)}
            className={`rounded-md px-2 py-1 text-sm ${spec.kind === k.id ? 'bg-ink-800 text-ink-100' : 'text-ink-300 hover:bg-ink-800'}`}>
            {k.label}
          </button>
        ))}
      </fieldset>
      <table className="text-sm">
        <thead>
          <tr className="text-left text-xs text-ink-400"><th scope="col" className="px-2 py-1 font-normal">Label</th><th scope="col" className="px-2 py-1 font-normal">Value</th></tr>
        </thead>
        <tbody>
          {spec.labels.map((label, i) => (
            <tr key={i}>
              <td className="px-1 py-0.5">
                <input aria-label={`Label ${i + 1}`} value={label} className={FIELD} onChange={(e) => {
                  const labels = spec.labels.map((l, j) => (j === i ? e.target.value : l));
                  apply({ ...spec, labels }, 'Changed a chart label', `chart-label-${element.id}-${i}`);
                }} />
              </td>
              <td className="px-1 py-0.5 align-top">
                <input
                  aria-label={`Value ${i + 1}`}
                  aria-invalid={problem[i] ? true : undefined}
                  inputMode="decimal"
                  value={drafts[i] ?? ''}
                  className={FIELD}
                  onChange={(e) => {
                    const text = e.target.value;
                    setDrafts((d) => d.map((x, j) => (j === i ? text : x)));
                    const n = parseValue(text);
                    if (n === null) {
                      setProblem((p) => ({ ...p, [i]: 'Type a number, such as 12.' }));
                      return;
                    }
                    setProblem((p) => {
                      const { [i]: _gone, ...rest } = p;
                      return rest;
                    });
                    apply({ ...spec, values: spec.values.map((v, j) => (j === i ? n : v)) }, 'Changed a chart value', `chart-value-${element.id}-${i}`);
                  }}
                />
                {problem[i] ? <span role="alert" className="mt-1 block text-xs text-warn">{problem[i]}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
