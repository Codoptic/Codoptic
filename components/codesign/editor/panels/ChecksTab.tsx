'use client';

import { useMemo, useState } from 'react';
import { checkDesign, passes } from '@/lib/codesign/checks';
import type { BoardBoxes, Finding } from '@/lib/codesign/types';
import type { PanelProps } from './types';

/** Runs the design's quality checks on the boxes the preview measured. Faults come first; Select picks the element, Fix it sends the finding to the chat. */
export function ChecksTab({ design, measured, select, draft }: PanelProps) {
  const [ran, setRan] = useState(false);
  const boards: BoardBoxes[] = useMemo(() => Object.entries(measured).map(([board, b]) => ({ board, revision: design.revision, boxes: b })), [measured, design.revision]);
  const findings: Finding[] = useMemo(() => (ran ? checkDesign({ design, measured: boards }) : []), [ran, design, boards]);
  const faults = findings.filter((f) => f.level === 'fault');
  return (
    <section className="space-y-3 p-3 text-sm text-ink-100" aria-label="Checks">
      <div className="flex items-center justify-between gap-2">
        <p role="status">{!ran ? 'Not checked yet.' : passes(findings) ? 'No faults found.' : `${faults.length} ${faults.length === 1 ? 'fault' : 'faults'} to fix`}{ran && findings.length > faults.length ? `, ${findings.length - faults.length} advice` : ''}</p>
        <button type="button" onClick={() => setRan(true)} className="min-h-9 rounded-md border border-ink-700 px-3 hover:bg-ink-800 md:min-h-0 md:py-1">{ran ? 'Check again' : 'Check design'}</button>
      </div>
      <ul className="space-y-2">
        {findings.map((f, i) => (
          <li key={`${f.rule}-${f.board}-${f.element ?? ''}-${i}`} className="rounded-md border border-ink-800 p-2">
            <p className="text-ink-200">{f.text}</p>
            <div className="mt-1 flex gap-2">
              <button type="button" onClick={() => select(f.board, f.element ?? null)} className="min-h-9 rounded-md px-2 text-accent hover:bg-ink-800 md:min-h-0 md:py-1">Select</button>
              <button type="button" onClick={() => draft(`Fix this check finding on ${f.board}${f.element ? `, element ${f.element}` : ''}: ${f.text}`)} className="min-h-9 rounded-md px-2 text-accent hover:bg-ink-800 md:min-h-0 md:py-1">Fix it</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
