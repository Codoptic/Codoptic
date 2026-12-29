'use client';

import { ChevronDown, CircleCheck, CircleDashed, CircleX } from 'lucide-react';
import { useId, useState } from 'react';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import type { MissionView } from '@/lib/code-space/runtime/goalStore';
import { formatDuration } from '@/lib/code-space/runInfo';
import {
  CHECK_BY_WORDS, CHECK_RESULT_WORDS, ITEM_WORDS, newestRounds, orderedPoints, POINT_WORDS, type PointState,
} from '@/lib/code-space/client/missionFacts';

const POINT_ICON: Record<PointState, typeof CircleCheck> = { shown: CircleCheck, open: CircleX, waiting: CircleDashed };
const POINT_ICON_TONE: Record<PointState, string> = { shown: 'text-accent-cool', open: 'text-warn', waiting: 'text-ink-400' };

function when(at: number | undefined): string {
  return at ? new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
}

/** One named part of the mission. Titles are plain words: no capitals spaced out. */
function Part({ title, children }: { title: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-1.5">
      <h3 id={id} className="text-[13px] font-medium leading-5 text-ink-200">{title}</h3>
      {children}
    </section>
  );
}

function RoundLine({ round }: { round: MissionView['rounds'][number] }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  return (
    <li className="border-b border-ink-800 last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailId}
        onClick={() => setOpen((value) => !value)}
        className="ui-target flex min-h-11 w-full items-center gap-2 py-1 text-left text-[13px] leading-5 text-ink-200 hover:text-ink-100"
      >
        <ChevronDown size={16} aria-hidden className={`shrink-0 text-ink-400 transition-transform ${open ? 'rotate-180' : ''}`} />
        <span className="min-w-0 flex-1 truncate tabular-nums">
          Round {round.n} · {round.shown} of {round.of} shown · {formatDuration(round.ms)} · {round.files} {round.files === 1 ? 'file' : 'files'}
        </span>
      </button>
      {open && (
        <div id={detailId} className="space-y-1 pb-2 pl-6 text-[13px] leading-5 text-ink-300">
          {round.failed.length > 0 && <p>Failed: {round.failed.join(', ')}</p>}
          {round.note && <MarkdownRenderer markdown={round.note} className="text-ink-300" contentClassName="text-[13px] leading-5" />}
          <p className="text-ink-400">{when(round.at)}</p>
        </div>
      )}
    </li>
  );
}

/**
 * The mission's sections for the Mac run header and the phone sheet: done when, checks, found on the way, out of scope and the last
 * rounds. Points not yet shown come first; long lists scroll inside their own area on a wide screen; on a phone the sheet scrolls as one.
 */
export function MissionSections({ mission }: { mission: MissionView }) {
  const points = orderedPoints(mission);
  const items = mission.items;
  return (
    <div className="space-y-4 text-[13px] leading-5 text-ink-300">
      <Part title="Done when">
        {points.length ? (
          <ul className="space-y-1.5 sm:max-h-60 sm:overflow-y-auto pr-1">
            {points.map((point) => {
              const Icon = POINT_ICON[point.state];
              return (
                <li key={point.number} className="flex gap-2">
                  <Icon size={16} aria-hidden className={`mt-0.5 shrink-0 ${POINT_ICON_TONE[point.state]}`} />
                  <span className="min-w-0 flex-1 break-words">
                    <span className="tabular-nums text-ink-400">{point.number}. </span><MarkdownRenderer markdown={point.text} className="inline text-ink-300" contentClassName="text-[13px] leading-5" />
                    <span className={`ml-2 whitespace-nowrap ${point.state === 'open' ? 'text-warn' : 'text-ink-400'}`}>· {POINT_WORDS[point.state]}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : <p className="text-ink-400">No points yet.</p>}
      </Part>

      <Part title="Checks">
        {mission.checks.length ? (
          <ul className="space-y-2 sm:max-h-48 sm:overflow-y-auto pr-1">
            {mission.checks.map((check, index) => (
              <li key={`${index}:${check.command}`} className="min-w-0">
                <code className="block break-all font-mono text-[13px] text-ink-100">{check.command}</code>
                <p className="text-ink-400">
                  {CHECK_RESULT_WORDS[check.result ?? 'none']}
                  {check.at ? ` at ${when(check.at)}` : ''}
                  {' · '}{CHECK_BY_WORDS[check.by]}
                </p>
              </li>
            ))}
          </ul>
        ) : <p className="text-ink-400">No checks yet.</p>}
      </Part>

      <Part title="Found on the way">
        {items.length ? (
          <ul className="space-y-1.5 sm:max-h-48 sm:overflow-y-auto pr-1">
            {items.map((item, index) => (
              <li key={`${index}:${item.text}`} className="break-words">
                <span className="text-ink-400">{ITEM_WORDS[item.state]} · </span><MarkdownRenderer markdown={item.text} className="inline text-ink-300" contentClassName="text-[13px] leading-5" />
                {item.why && <MarkdownRenderer markdown={item.why} className="text-ink-400" contentClassName="text-[13px] leading-5" />}
              </li>
            ))}
          </ul>
        ) : <p className="text-ink-400">Nothing found yet.</p>}
      </Part>

      <Part title="Out of scope">
        {mission.outOfScope.length ? (
          <ul className="list-disc space-y-1 sm:max-h-40 sm:overflow-y-auto pl-5 pr-1">
            {mission.outOfScope.map((text, index) => <li key={`${index}:${text}`} className="break-words"><MarkdownRenderer markdown={text} className="text-ink-300" contentClassName="text-[13px] leading-5" /></li>)}
          </ul>
        ) : <p className="text-ink-400">Nothing marked out of scope.</p>}
      </Part>

      <Part title="Last rounds">
        {mission.rounds.length ? (
          <ul className="sm:max-h-64 sm:overflow-y-auto pr-1">
            {newestRounds(mission).map((round) => <RoundLine key={round.n} round={round} />)}
          </ul>
        ) : <p className="text-ink-400">No rounds yet.</p>}
      </Part>
    </div>
  );
}
