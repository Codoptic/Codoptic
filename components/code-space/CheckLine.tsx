'use client';

import { useState } from 'react';
import { ChevronRight, CircleCheck, CircleX, MinusCircle } from 'lucide-react';
import { failedPart, outputLines } from './checkOutput';

type Status = 'passed' | 'failed' | 'skipped';

const ICON: Record<Status, typeof CircleCheck> = { passed: CircleCheck, failed: CircleX, skipped: MinusCircle };
const TONE: Record<Status, string> = { passed: 'text-accent-cool', failed: 'text-danger', skipped: 'text-warn' };
const WORD: Record<Status, string> = { passed: 'Passed', failed: 'Failed', skipped: 'Not run' };

/**
 * One check in the conversation: a line with its state, command and time. It opens to its output. A passed check is one line;
 * a failed one opens to the part of the output that says what failed.
 */
export function CheckLine({ status, command, output, at }: { status: Status; command: string; output?: string; at: number }) {
  const [open, setOpen] = useState(false);
  const Icon = ICON[status];
  const shown = output ? (status === 'failed' ? failedPart(output) : output) : '';
  const time = new Date(at).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
  return (
    <div className="min-w-0 max-w-full rounded-lg border border-ink-700 bg-ink-900 px-3 py-1.5 text-[13px] leading-5">
      <button
        type="button"
        aria-expanded={output ? open : undefined}
        disabled={!output}
        onClick={() => setOpen((value) => !value)}
        className="ui-row flex w-full min-w-0 items-center gap-2 rounded text-left disabled:cursor-default"
      >
        <Icon size={16} strokeWidth={1.9} aria-hidden className={`shrink-0 ${TONE[status]}`} />
        <span className={`shrink-0 ${TONE[status]}`}>{WORD[status]}</span>
        <code className="min-w-0 flex-1 truncate font-mono text-ink-200" title={command}>{command}</code>
        <time dateTime={new Date(at).toISOString()} className="shrink-0 tabular-nums text-ink-400">{time}</time>
        {output && <ChevronRight size={14} aria-hidden className={`shrink-0 text-ink-400 transition-transform ${open ? 'rotate-90' : ''}`} />}
      </button>
      {open && output && (
        <div className="mt-2">
          {status === 'failed' && <p className="mb-1 text-ink-300">The part that failed ({outputLines(output)} lines in all):</p>}
          <pre className="max-h-64 max-w-full overflow-auto whitespace-pre-wrap break-words rounded-md bg-ink-950 p-2 font-mono text-[13px] text-ink-300">{shown}</pre>
        </div>
      )}
    </div>
  );
}
