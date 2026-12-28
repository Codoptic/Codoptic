'use client';

import type { AuditRow } from '@/lib/tic/types';
import { ALLOWED_WORDS, toolWords, whenOf } from './labels';
import { EmptyNote } from './shared';

/** What Tic did for the person, newest first: the thing, when, to whom, and how it was allowed. */
export function ActivityPanel({ rows, now }: { rows: AuditRow[]; now: number }) {
  if (rows.length === 0) {
    return <EmptyNote>Nothing yet. Tic lists here each thing it does for you, and how you allowed it.</EmptyNote>;
  }
  return (
    <ol aria-label="Activity" className="divide-y divide-ink-700">
      {rows.map((row, index) => {
        const to = row.target && (row.kind === 'send' || row.kind === 'share');
        // A failed step says so in words; a refused one already says Refused.
        const failed = !row.ok && row.by !== 'refused';
        return (
          <li key={`${row.at}-${row.tool}-${index}`} className="space-y-1 py-3">
            <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px] leading-5 text-ink-400">
              <time dateTime={new Date(row.at).toISOString()}>{whenOf(row.at, now)}</time>
              <span className={row.by === 'refused' ? 'font-medium text-warn' : 'font-medium text-ink-300'}>{ALLOWED_WORDS[row.by]}</span>
            </p>
            <p className="break-words text-base leading-6 text-ink-100">{toolWords(row.tool)}</p>
            {row.target && <p className="break-words text-[15px] leading-6 text-ink-300">{to ? `To ${row.target}` : row.target}</p>}
            {failed && <p className="text-[13px] font-semibold leading-5 text-danger">Failed</p>}
          </li>
        );
      })}
    </ol>
  );
}
