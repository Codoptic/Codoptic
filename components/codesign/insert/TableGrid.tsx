'use client';

import { useState } from 'react';
import type { Board, DesignElement, DesignOp } from '@/lib/codesign/types';
import { addColumnOps, addRowOps, cellOps, removeColumnOps, removeRowOps, tableRows } from './table';
import { newRequestId } from '../client/planChange';

const BUTTON = 'rounded-md px-2 py-1 text-sm text-ink-300 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-40';
const FIELD = 'w-full min-w-24 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100';

/**
 * A table's cells typed in a grid. Tab moves to the next cell, as the cells sit in reading order. Rows and columns are added and
 * removed one at a time, each as one step.
 */
export function TableGrid({ board, element, act }: { board: Board; element: DesignElement; act: (ops: DesignOp[], label: string, merge?: string) => void }) {
  const rows = tableRows(element);
  const [problem, setProblem] = useState<Record<string, string>>({});
  const newId = () => newRequestId().slice(0, 12);
  const columns = Math.max(0, ...rows.map((r) => r.cells.length));
  const run = (ops: DesignOp[], label: string) => {
    if (ops.length) act(ops, label);
  };

  return (
    <section aria-label="Table cells" className="flex flex-wrap items-start gap-4 border-b border-ink-800 bg-ink-900 px-3 py-2">
      <div role="group" aria-label="Rows and columns" className="flex flex-wrap items-center gap-1">
        <button type="button" className={BUTTON} onClick={() => run(addRowOps(board.id, element, newId), 'Added a row')}>Add row</button>
        <button type="button" className={BUTTON} disabled={rows.length <= 1} onClick={() => run(removeRowOps(board.id, element, rows[rows.length - 1]!.id), 'Removed a row')}>Remove row</button>
        <button type="button" className={BUTTON} onClick={() => run(addColumnOps(board.id, element, newId), 'Added a column')}>Add column</button>
        <button type="button" className={BUTTON} disabled={columns <= 1} onClick={() => run(removeColumnOps(board.id, element), 'Removed a column')}>Remove column</button>
      </div>
      <table className="text-sm">
        <tbody>
          {rows.map((row, r) => (
            <tr key={row.id}>
              {row.cells.map((cell, c) => (
                <td key={cell.id} className="px-1 py-0.5 align-top">
                  <input
                    aria-label={`Row ${r + 1}, column ${c + 1}`}
                    aria-invalid={problem[cell.id] ? true : undefined}
                    value={cell.text}
                    className={FIELD}
                    onChange={(e) => {
                      const ops = cellOps(board.id, cell.id, e.target.value);
                      if (!ops) {
                        setProblem((p) => ({ ...p, [cell.id]: 'Keep a cell to 200 characters or fewer.' }));
                        return;
                      }
                      setProblem((p) => {
                        const { [cell.id]: _gone, ...rest } = p;
                        return rest;
                      });
                      act(ops, 'Changed a table cell', `table-cell-${cell.id}`);
                    }}
                  />
                  {problem[cell.id] ? <span role="alert" className="mt-1 block text-xs text-warn">{problem[cell.id]}</span> : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
