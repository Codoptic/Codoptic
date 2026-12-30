'use client';

import { useState } from 'react';
import { checkLink } from './textLinks';

export interface LinkTarget {
  label: string;
  href: string;
}

const FIELD = 'h-8 w-full min-w-0 rounded-md border border-ink-700 bg-ink-950 px-2 text-sm text-ink-100 placeholder:text-ink-500 focus-visible:outline-2 focus-visible:outline-accent';
const BUTTON = 'inline-flex min-h-8 items-center justify-center rounded-md px-2 text-sm text-ink-200 hover:bg-ink-800 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

/**
 * The link box of the text bar: type an address or pick a board of the design. Only what checkLink accepts is sent; a problem
 * is said in words, in the box, and nothing changes.
 */
export function TextBarLinkBox({
  current,
  targets,
  onApply,
  onRemove,
}: {
  current: string | null;
  targets: LinkTarget[];
  onApply: (href: string) => void;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState(current ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const apply = () => {
    const outcome = checkLink(draft);
    if (outcome.ok) onApply(outcome.href);
    else setProblem(outcome.reason);
  };
  return (
    <div role="dialog" aria-label="Link settings" className="grid w-64 gap-2">
      <label className="grid gap-1 text-xs text-ink-400">
        <span>Link address</span>
        <input
          aria-label="Link address"
          className={FIELD}
          value={draft}
          placeholder="#name, or pick a board"
          onChange={(e) => {
            setDraft(e.target.value);
            setProblem(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              apply();
            }
          }}
        />
      </label>
      {problem ? <p role="alert" className="text-xs text-danger">{problem}</p> : null}
      <div className="flex items-center justify-between gap-2">
        {current !== null ? <button type="button" aria-label="Remove link" className={BUTTON} onClick={onRemove}>Remove link</button> : <span />}
        <button type="button" aria-label="Apply link" className={`${BUTTON} bg-accent text-on-accent hover:bg-accent hover:brightness-110`} onClick={apply}>Apply</button>
      </div>
      {targets.length ? (
        <div role="group" aria-label="Boards in this design" className="grid gap-0.5 border-t border-ink-800 pt-2">
          {targets.map((t) => (
            <button key={t.href} type="button" aria-label={`Link to ${t.label}`} data-link-target={t.href} className={`${BUTTON} justify-start truncate`} onClick={() => onApply(t.href)}>
              {t.label}
            </button>
          ))}
        </div>
      ) : null}
      <p className="text-xs text-ink-500">Links go to a board in this design. Outside addresses are not allowed yet.</p>
    </div>
  );
}
