'use client';

import React from 'react';
import type { WatchingView } from '@/lib/tic/watching';

/** Plain-words list of what Tic is doing for the person: rules, watches, meeting preparation, and the last 30 days of tidy-ups. */
export interface WatchingPanelProps {
  view: WatchingView;
  now: number;
  onStopRule(id: string): void;
  onStopWatch(id: string): void;
  onPutBack(runId: string): void;
}

const when = (at: number | undefined | null, now: number): string => {
  if (at === undefined || at === null) return 'Not run yet';
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(at).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};

export function WatchingPanel({ view, now, onStopRule, onStopWatch, onPutBack }: WatchingPanelProps) {
  return (
    <section aria-label="Watching" className="flex flex-col gap-6 p-4 text-[15px] text-ink-200">
      <h2 className="text-lg font-semibold text-ink-100">Watching</h2>

      <div>
        <h3 className="mb-2 font-medium text-ink-100">Keep-tidy rules</h3>
        {view.rules.length === 0 ? <p className="text-ink-400">No folder is being kept tidy.</p> : null}
        <ul className="flex flex-col gap-2">
          {view.rules.map((rule) => (
            <li key={rule.id} className="flex items-start justify-between gap-3">
              <span>
                <span className="block">{rule.folder ? rule.folder.split('/').pop() : 'Keep-tidy'}</span>
                <span className="block text-ink-400">{rule.problem ?? rule.what}</span>
                <span className="block text-ink-400">Last ran: {when(rule.lastRunAt, now)}{rule.stopped ? ' · Stopped' : ''}</span>
              </span>
              {rule.stopped || rule.problem ? null : <button type="button" aria-label={`Stop keeping ${rule.folder.split('/').pop()} tidy`} onClick={() => onStopRule(rule.id)}>Stop</button>}
            </li>
          ))}
        </ul>
      </div>

      <div>
        <h3 className="mb-2 font-medium text-ink-100">Watches</h3>
        {view.watches.length === 0 ? <p className="text-ink-400">Nothing is being watched.</p> : null}
        <ul className="flex flex-col gap-2">
          {view.watches.map((watch) => (
            <li key={watch.id} className="flex items-start justify-between gap-3">
              <span>
                <span className="block">{watch.title}</span>
                <span className="block text-ink-400">{watch.problem ?? watch.what}</span>
                <span className="block text-ink-400">Last checked: {when(watch.lastCheckedAt, now)}{watch.enabled ? '' : ' · Paused'}</span>
              </span>
              <button type="button" aria-label={`Stop watching ${watch.title}`} onClick={() => onStopWatch(watch.id)}>Stop</button>
            </li>
          ))}
        </ul>
      </div>

      <div>
        <h3 className="mb-2 font-medium text-ink-100">Meeting preparation</h3>
        <p className="text-ink-400">
          {view.meetingPrep.on ? `On: Tic offers a short note ${view.meetingPrep.minutesBefore} minutes before a meeting.` : 'Off: Tic does not offer notes before meetings.'}
        </p>
      </div>

      <div>
        <h3 className="mb-2 font-medium text-ink-100">Tidy-ups, last 30 days</h3>
        {view.tidyUps.length === 0 ? <p className="text-ink-400">No tidy-ups in the last 30 days.</p> : null}
        <ul className="flex flex-col gap-2">
          {view.tidyUps.map((run) => (
            <li key={run.runId} className="flex items-start justify-between gap-3">
              <span>
                <span className="block">{when(run.at, now)}</span>
                <span className="block text-ink-400">{run.why}</span>
              </span>
              {run.canPutBack ? <button type="button" aria-label={`Put back the tidy-up from ${when(run.at, now)}`} onClick={() => onPutBack(run.runId)}>Put it back</button> : null}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
