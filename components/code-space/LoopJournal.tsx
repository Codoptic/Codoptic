'use client';

import { ListChecks } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ErrorLine, IconButton } from '@/components/ui';
import { describeNetworkError } from '@/lib/code-space/client/networkError';

export interface JournalRow {
  round: number;
  stage: string;
  result: string;
  evidence: string;
  decision: string;
}
export interface JournalView {
  rows: JournalRow[];
  monitors: Array<{ id: string; kind: 'job' | 'file'; reason: string }>;
  rounds: number;
}

/** The journal of a conversation's long work, read from the server. */
export async function fetchJournal(sessionId: string): Promise<JournalView> {
  try {
    const answer = await fetch(`/api/code-space/journal?session=${encodeURIComponent(sessionId)}`);
    const body = (await answer.json().catch(() => ({}))) as Partial<JournalView> & { error?: string };
    if (!answer.ok) throw new Error(body.error ?? 'The journal could not be read.');
    return { rows: body.rows ?? [], monitors: body.monitors ?? [], rounds: body.rounds ?? 0 };
  } catch (error) {
    throw new Error(describeNetworkError(error));
  }
}

/**
 * Opens the rounds as a short table: stage, result and the commands folded into each round. Read when opened, and again whenever
 * `liveKey` changes while it is open (the conversation passes a key that moves as its events arrive), so the rows keep up with the work.
 */
export function LoopJournal({ sessionId, liveKey }: { sessionId: string; liveKey?: string }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<JournalView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetchJournal(sessionId)
      .then((next) => {
        if (!alive) return;
        setView(next);
        setError(null);
      })
      .catch((failure: unknown) => alive && setError(failure instanceof Error ? failure.message : 'The journal could not be read.'));
    return () => {
      alive = false;
    };
  }, [open, sessionId, liveKey, attempt]);
  return (
    <div className="mt-1">
      <IconButton icon={ListChecks} label="Journal" tip="Rounds of this work and their evidence" pressed={open} onClick={() => setOpen((value) => !value)} />
      {open && (
        <div className="mt-1 text-[13px] text-ink-300">
          <ErrorLine message={error} onRetry={() => setAttempt((count) => count + 1)} />
          {!error && !view && <p className="text-ink-400">Reading the journal…</p>}
          {view && view.monitors.length > 0 && (
            <ul className="mb-1 list-none space-y-0.5">
              {view.monitors.map((monitor) => <li key={monitor.id}>Watching {monitor.kind === 'job' ? 'a command' : 'a file'}: {monitor.reason}</li>)}
            </ul>
          )}
          {view && view.rows.length === 0 && <p className="text-ink-400">Nothing recorded yet.</p>}
          {view && view.rows.length > 0 && (
            <div className="max-h-64 overflow-auto">
              <table className="w-full border-collapse text-left">
                <thead className="text-ink-400">
                  <tr><th className="py-1 pr-2 font-medium">Round</th><th className="py-1 pr-2 font-medium">Stage</th><th className="py-1 pr-2 font-medium">Result</th><th className="py-1 font-medium">Evidence</th></tr>
                </thead>
                <tbody>
                  {view.rows.map((row, index) => (
                    <tr key={`${row.round}-${row.stage}-${index}`} className="border-t border-ink-800 align-top">
                      <td className="py-1 pr-2 tabular-nums">{row.round}</td>
                      <td className="py-1 pr-2">{row.stage}</td>
                      <td className="py-1 pr-2">{row.result}</td>
                      <td className="py-1 break-words">{row.evidence || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
