'use client';

import { useEffect, useState } from 'react';
import { Dialog } from '@/components/ui';
import type { JournalRoundView } from '@/lib/remote/reports';

/** The loop journal of a conversation, read on the phone: its latest stage on the session header, and the table behind a tap. */
export function useJournal(runId: string, live: boolean): JournalRoundView[] {
  const [rounds, setRounds] = useState<JournalRoundView[]>([]);
  useEffect(() => {
    let stale = false;
    const load = () => fetch(`/api/phone/runs/${encodeURIComponent(runId)}/journal`).then((response) => (response.ok ? response.json() : null)).then((value: { rounds: JournalRoundView[] } | null) => { if (!stale && value) setRounds(value.rounds); }).catch(() => undefined);
    void load();
    // A round moves on while the work runs, so it is read again while the line is live.
    const timer = live ? setInterval(load, 20_000) : undefined;
    return () => { stale = true; if (timer) clearInterval(timer); };
  }, [runId, live]);
  return rounds;
}

/** The latest stage: the last entry of the last round. */
export function latestStage(rounds: readonly JournalRoundView[]): string | null {
  const last = rounds.at(-1);
  return last?.entries.at(-1)?.stage ?? null;
}

export function JournalSheet({ rounds, onClose }: { rounds: readonly JournalRoundView[]; onClose: () => void }) {
  return (
    <Dialog title="Stage journal" description="The last rounds of this conversation, newest last." onClose={onClose}>
      <div className="space-y-4">
        {rounds.map((round) => (
          <section key={round.n} aria-label={`Round ${round.n}`}>
            <h3 className="mb-1 text-sm font-semibold text-ink-300">Round {round.n}{round.decision ? `, ${round.decision.replace('_', ' ')}` : ''}</h3>
            <ul className="space-y-2">
              {round.entries.map((entry) => (
                <li key={`${entry.stage}-${entry.at}`} className="text-[15px] leading-[22px] text-ink-200">
                  <span className="font-medium text-ink-100">{entry.stage}</span>{entry.acceptance ? <span className={entry.acceptance === 'fail' ? ' text-danger' : ' text-ink-300'}> · {entry.acceptance === 'pass' ? 'Passed' : 'Failed'}</span> : null}
                  <span className="block break-words text-ink-300">{entry.summary}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {!rounds.length && <p className="text-base text-ink-300">No stages recorded yet.</p>}
      </div>
    </Dialog>
  );
}
