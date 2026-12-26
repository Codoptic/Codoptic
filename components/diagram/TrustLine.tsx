'use client';

import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { IconButton } from '@/components/ui';
import type { EvidenceState } from '@/lib/diagram-drift/evidence';
import type { DiagramSource } from '@/lib/state/projectStorage';
import type { Evidence } from './useNodeEvidence';

const MAX_LISTED = 50;

function count(evidence: Evidence, state: EvidenceState): number {
  return Object.values(evidence).filter((item) => item.state === state).length;
}

/**
 * One line for a diagram made from a repository: the commit it was checked against, what it holds, and how much of it
 * still matches the code. Details shows what the agent read and its own summary. Null-evidence says "Not checked", never
 * "Checked".
 */
export function TrustLine({
  source,
  boxes,
  links,
  evidence,
}: {
  source: DiagramSource;
  boxes: number;
  links: number;
  evidence: Evidence | null;
}) {
  const [open, setOpen] = useState(false);
  const trust = source.trust;
  const commit = source.commit ? source.commit.slice(0, 7) : null;
  const moved = evidence ? count(evidence, 'moved') : 0;
  const removed = evidence ? count(evidence, 'removed') : 0;
  const status = !evidence ? 'Not checked' : moved + removed > 0 ? 'Drifted' : 'Checked';
  const linked = evidence ? Object.values(evidence).filter((item) => item.state !== 'no-source').length : 0;
  // One thing to know at a glance: does the picture still match. The counts and the commit are under the arrow.
  const short = !evidence
    ? 'Not checked against the code'
    : moved + removed > 0
      ? `${moved + removed} of ${linked} boxes no longer match the code`
      : linked === 0
        ? 'No box is linked to the code'
        : 'Matches the code';
  const counts = `${boxes} ${boxes === 1 ? 'box' : 'boxes'}, ${links} ${links === 1 ? 'link' : 'links'}${evidence ? `, ${linked} linked to source` : ''}${moved ? `, ${moved} moved` : ''}${removed ? `, ${removed} removed` : ''}.`;

  return (
    <section
      aria-label="Diagram check"
      className="absolute left-3 top-3 z-10 max-w-[min(460px,calc(100%-1.5rem))] rounded-lg border border-ink-700 bg-ink-900/95 py-1 pl-3 pr-1 text-[13px] text-ink-200 shadow-lg backdrop-blur-sm"
    >
      <div className="flex items-center gap-x-1">
        <span className={status === 'Drifted' ? 'text-warn' : status === 'Checked' ? 'text-accent-cool' : 'text-ink-300'}>{short}</span>
        <IconButton icon={open ? ChevronUp : ChevronDown} label={open ? 'Hide details' : 'Details'} size="sm" aria-expanded={open} onClick={() => setOpen((value) => !value)} />
      </div>
      {open && (
        <div className="mt-1 space-y-2 border-t border-ink-700 pb-1 pt-2">
          <p className="text-ink-400">{counts} {commit ? `Drawn at commit ${commit}.` : ''}</p>
          {trust ? (
            <>
              {trust.summary && <p className="leading-5 text-ink-300">{trust.summary}</p>}
              <p className="text-ink-400">
                Read {trust.filesReadCount} {trust.filesReadCount === 1 ? 'file' : 'files'}
                {trust.filesReadCount > trust.filesRead.length ? `; first ${trust.filesRead.length} listed` : ''}.
              </p>
              <ul className="max-h-40 space-y-0.5 overflow-y-auto font-mono text-[13px] text-ink-300">
                {trust.filesRead.slice(0, MAX_LISTED).map((file) => (
                  <li key={file} className="truncate">{file}</li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-ink-400">Run details were not kept for this diagram.</p>
          )}
        </div>
      )}
    </section>
  );
}
