'use client';

import { Pause, Play, Square, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui';
import type { WatchingView, WatchingRule, WatchingWatch, WatchingTidyUp } from '@/lib/tic/watching';
import type { TicProfile } from '@/lib/tic/types';
import { EmptyNote, Heading, type Act } from './shared';

/** The example the empty state offers, one press away. */
export const WATCHING_EXAMPLE = 'Keep my Downloads tidy';

export interface WatchingPanelProps {
  tic: TicProfile;
  view: WatchingView;
  now: number;
  live: boolean;
  act: Act;
  /** Puts the example in the chat box, so the person can send it. */
  onExample(text: string): void;
}

const whenOf = (at: number, now: number): string => {
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(at).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};

/** A state word the person can read at a glance: "Paused" and "Stopped" are never shown as plain text. */
function Badge({ tone, children }: { tone: 'warn' | 'plain'; children: string }) {
  return <span className={`rounded-full px-2.5 py-0.5 text-[13px] leading-5 ${tone === 'warn' ? 'bg-warn/15 text-warn' : 'bg-ink-700 text-ink-300'}`}>{children}</span>;
}

/** Stop cannot be undone, so it asks first; Pause and Resume do not, because they change nothing that is lost. */
function StopLine({ label, onStop, onKeep, busy }: { label: string; onStop(): void; onKeep(): void; busy: boolean }) {
  return (
    <div className="mt-2 flex flex-col gap-2 rounded-xl bg-ink-800 p-3 sm:flex-row sm:items-center sm:justify-between">
      <span className="text-[15px] text-ink-200">{label}</span>
      <div className="flex gap-2">
        <Button className="min-h-11" onClick={onKeep} disabled={busy}>Keep it</Button>
        <Button tone="stop" filled className="min-h-11" busy={busy} onClick={onStop}>Stop for good</Button>
      </div>
    </div>
  );
}

export function WatchingPanel({ tic, view, now, live, act, onExample }: WatchingPanelProps) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (key: string, action: Parameters<Act>[0]) => {
    setBusy(key);
    const reply = await act(action);
    setBusy(null);
    setConfirming(null);
    setProblem(reply.ok ? null : reply.error ?? 'That did not work. Try again.');
  };
  const empty = view.rules.length === 0 && view.watches.length === 0 && view.tidyUps.length === 0;

  return (
    <section aria-labelledby="watching-heading" className="flex flex-col gap-6 text-[15px] text-ink-200">
      <div>
        <h2 id="watching-heading" className="text-lg font-semibold text-ink-100">Watching</h2>
        <p className="text-ink-300">What Tic keeps an eye on for you, and what it has tidied. Pause stops it for now; Stop for good ends it.</p>
        {problem && <p role="alert" className="mt-2 text-[13px] text-danger">{problem}</p>}
      </div>

      {empty && (
        <EmptyNote>
          <span className="block">Nothing is being watched or kept tidy yet.</span>
          <span className="mt-2 block">Ask Tic in chat, for example:</span>
          <Button className="mt-3 min-h-11 w-full justify-center sm:w-auto" onClick={() => { onExample(WATCHING_EXAMPLE); }}>
            {`Try: “${WATCHING_EXAMPLE}”`}
          </Button>
        </EmptyNote>
      )}

      {view.rules.length > 0 && (
        <div className="flex flex-col gap-2">
          <Heading id="watching-rules">Folders kept tidy</Heading>
          <ul aria-labelledby="watching-rules" className="flex flex-col gap-2">
            {view.rules.map((rule: WatchingRule) => {
              const name = rule.folder ? rule.folder.split('/').pop() : 'Folder';
              return (
                <li key={rule.id} className="rounded-2xl border border-ink-700 p-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="min-w-0 break-words text-base font-medium text-ink-100">{name}</p>
                    {rule.stopped ? <Badge tone="plain">Stopped</Badge> : rule.paused ? <Badge tone="warn">Paused</Badge> : null}
                  </div>
                  <p className="mt-1 break-words text-[15px] leading-6 text-ink-300">{rule.problem ?? rule.what}</p>
                  {/* A stopped folder will not run again, so "No scheduled run yet" is left out for it. */}
                  {!rule.stopped || rule.lastRunAt !== undefined ? <p className="text-[13px] leading-5 text-ink-400">{rule.lastRunAt === undefined ? 'No scheduled run yet' : `Last ran ${whenOf(rule.lastRunAt, now)}`}</p> : null}
                  {!rule.stopped && !rule.problem && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {rule.paused ? (
                        <Button icon={Play} className="min-h-11" disabled={!live || busy !== null} busy={busy === `rule-${rule.id}`} onClick={() => void run(`rule-${rule.id}`, { do: 'rule.resume', tic: tic.id, id: rule.id })}>Resume</Button>
                      ) : (
                        <Button icon={Pause} className="min-h-11" disabled={!live || busy !== null} busy={busy === `rule-${rule.id}`} onClick={() => void run(`rule-${rule.id}`, { do: 'rule.pause', tic: tic.id, id: rule.id })}>Pause</Button>
                      )}
                      <Button icon={Square} tone="stop" className="min-h-11" disabled={!live || busy !== null} onClick={() => setConfirming(`rule-${rule.id}`)}>Stop</Button>
                    </div>
                  )}
                  {confirming === `rule-${rule.id}` && (
                    <StopLine label={`Stop keeping ${name} tidy? It cannot be started again: say yes to a new rule to begin.`} busy={busy !== null} onKeep={() => setConfirming(null)} onStop={() => void run(`rule-${rule.id}`, { do: 'rule.stop', tic: tic.id, id: rule.id })} />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {view.watches.length > 0 && (
        <div className="flex flex-col gap-2">
          <Heading id="watching-watches">Watches</Heading>
          <ul aria-labelledby="watching-watches" className="flex flex-col gap-2">
            {view.watches.map((watch: WatchingWatch) => (
              <li key={watch.id} className="rounded-2xl border border-ink-700 p-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 break-words text-base font-medium text-ink-100">{watch.title}</p>
                  {watch.paused && <Badge tone="warn">Paused</Badge>}
                </div>
                <p className="mt-1 break-words text-[15px] leading-6 text-ink-300">{watch.problem ?? watch.what}</p>
                <p className="text-[13px] leading-5 text-ink-400">{watch.lastCheckedAt === null ? 'Not checked yet' : `Last checked ${whenOf(watch.lastCheckedAt, now)}`}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {watch.paused ? (
                    <Button icon={Play} className="min-h-11" disabled={!live || busy !== null} busy={busy === `watch-${watch.id}`} onClick={() => void run(`watch-${watch.id}`, { do: 'watch.resume', tic: tic.id, id: watch.id })}>Resume</Button>
                  ) : (
                    <Button icon={Pause} className="min-h-11" disabled={!live || busy !== null} busy={busy === `watch-${watch.id}`} onClick={() => void run(`watch-${watch.id}`, { do: 'watch.pause', tic: tic.id, id: watch.id })}>Pause</Button>
                  )}
                  <Button icon={Square} tone="stop" className="min-h-11" disabled={!live || busy !== null} onClick={() => setConfirming(`watch-${watch.id}`)}>Stop</Button>
                </div>
                {confirming === `watch-${watch.id}` && (
                  <StopLine label={`Stop watching ${watch.title}? It cannot be brought back; make a new watch to start again.`} busy={busy !== null} onKeep={() => setConfirming(null)} onStop={() => void run(`watch-${watch.id}`, { do: 'watch.remove', tic: tic.id, id: watch.id })} />
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <Heading id="watching-tidy">Tidy-ups, last 30 days</Heading>
        <p className="text-[13px] leading-5 text-ink-400">{`Meeting notes ${view.meetingPrep.on ? `are offered ${view.meetingPrep.minutesBefore} minutes before a meeting` : 'are off'}.`}</p>
        {view.tidyUps.length === 0 ? (
          <EmptyNote>Nothing has been tidied in the last 30 days. Ask Tic in chat to tidy a folder, and it will show here with Put it back.</EmptyNote>
        ) : (
          <ul aria-labelledby="watching-tidy" className="flex flex-col gap-2">
            {view.tidyUps.map((tidy: WatchingTidyUp) => (
              <li key={tidy.runId} className="flex flex-col gap-2 rounded-2xl border border-ink-700 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="break-words text-base font-medium text-ink-100">{`${tidy.folder} · ${tidy.moved} file${tidy.moved === 1 ? '' : 's'} · ${whenOf(tidy.at, now)}`}</p>
                  <p className="text-[13px] leading-5 text-ink-400">{tidy.why}</p>
                </div>
                {tidy.canPutBack ? (
                  <Button icon={Undo2} className="min-h-11 shrink-0" disabled={!live || busy !== null} busy={busy === `tidy-${tidy.runId}`} onClick={() => void run(`tidy-${tidy.runId}`, { do: 'tidy.putback', tic: tic.id, run: tidy.runId })}>Put it back</Button>
                ) : (
                  <Badge tone="plain">{tidy.status === 'undone' ? 'Put back' : 'Cannot be put back'}</Badge>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
