'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, MessageSquare, Square } from 'lucide-react';
import { Button, IconButton } from '@/components/ui';
import { describeNetworkError } from '@/lib/code-space/client/networkError';

/** One background helper as the helpers route returns it. */
export interface HelperRow {
  id: string;
  role: string;
  task: string;
  state: 'running' | 'done' | 'failed' | 'stopped' | 'timed_out' | 'cut_off';
  startedAt?: number;
  endedAt?: number;
  lastStep?: string;
  files?: string[];
  reported: boolean;
  report?: string;
}

/** A run's event, as far as the panel needs it: only its type is read. */
export interface RunEventLike {
  type: string;
}

/** Each state has a word beside its colour, so the colour is never the only sign. */
const STATES: Record<HelperRow['state'], { word: string; tone: string }> = {
  running: { word: 'Working', tone: 'text-accent-warm' },
  done: { word: 'Done', tone: 'text-accent-cool' },
  failed: { word: 'Failed', tone: 'text-danger' },
  stopped: { word: 'Stopped', tone: 'text-ink-400' },
  timed_out: { word: 'Timed out', tone: 'text-warn' },
  cut_off: { word: 'Cut off by a restart', tone: 'text-warn' },
};

/** How long the helper has run, or ran before it ended. */
function elapsed(helper: HelperRow, now: number): string {
  const start = helper.startedAt ?? now;
  const seconds = Math.max(0, Math.round(((helper.endedAt ?? now) - start) / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/**
 * The background helpers of a run: each one's name, task, state, time and last step, with its report, a note to it and a stop.
 * It reloads when the run's subagent events change, and every few seconds while a helper still works.
 */
export function HelpersPanel({ runId, events }: { runId: string; events?: ReadonlyArray<RunEventLike> }) {
  const [helpers, setHelpers] = useState<HelperRow[] | null>(null);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [noting, setNoting] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Changes in the run's events are the signal to reload; the count of subagent events is what changes.
  const subagentEvents = useMemo(() => (events ?? []).filter((event) => event.type.startsWith('subagent.')).length, [events]);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/code-space/runs/${encodeURIComponent(runId)}/helpers`, { cache: 'no-store' });
      const body = (await response.json()) as { helpers?: HelperRow[]; live?: boolean; error?: string };
      if (!response.ok || !body.helpers) throw new Error(body.error ?? 'The helpers could not be read.');
      setHelpers(body.helpers);
      setLive(Boolean(body.live));
      setError(null);
    } catch (caught) {
      setError(describeNetworkError(caught));
    }
  }, [runId]);

  useEffect(() => {
    void load();
  }, [load, subagentEvents]);

  const working = helpers?.some((helper) => helper.state === 'running') ?? false;
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      void load();
    }, 3000);
    return () => clearInterval(timer);
  }, [working, load]);

  async function act(helperId: string, action: 'stop' | 'message', text?: string) {
    setBusy(helperId);
    setNotice(null);
    try {
      const response = await fetch(`/api/code-space/runs/${encodeURIComponent(runId)}/helpers/${encodeURIComponent(helperId)}/${action}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: action === 'message' ? JSON.stringify({ text }) : undefined,
      });
      const body = (await response.json()) as { text?: string; error?: string };
      setNotice(response.ok ? body.text ?? 'Done.' : body.text ?? body.error ?? 'That did not work.');
      if (response.ok && action === 'message') {
        setNoting(null);
        setDraft('');
      }
    } catch (caught) {
      setNotice(describeNetworkError(caught));
    } finally {
      setBusy(null);
      void load();
    }
  }

  if (error && !helpers) return <p role="alert" className="text-sm text-danger">{error}</p>;
  if (!helpers) return <p className="text-sm text-ink-400">Reading the helpers...</p>;
  if (!helpers.length) return <p className="text-sm text-ink-400">No background helpers in this run.</p>;

  return (
    <section aria-label="Background helpers" className="text-sm text-ink-100">
      <p className="mb-2 text-ink-400">{live ? 'This run is live.' : 'This run is not live. Helpers still working when it stopped are cut off.'}</p>
      {error ? <p role="alert" className="mb-2 text-danger">{error}</p> : null}
      {notice ? <p role="status" className="mb-2 text-ink-400">{notice}</p> : null}
      <ul className="divide-y divide-ink-700 border-y border-ink-700">
        {helpers.map((helper) => {
          const state = STATES[helper.state];
          const reportOpen = open === helper.id;
          const noteOpen = noting === helper.id;
          const canAct = helper.state === 'running' && live;
          return (
            <li key={helper.id} className="py-2">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {helper.id} · {helper.role}
                  </p>
                  <p className="truncate text-ink-400" title={helper.task}>{helper.task}</p>
                  <p className="mt-1">
                    <span className={state.tone}>{state.word}</span>
                    <span className="text-ink-400"> · {elapsed(helper, now)}</span>
                    {helper.lastStep ? <span className="text-ink-400"> · last step {helper.lastStep}</span> : null}
                    {!helper.reported && helper.state !== 'running' ? <span className="text-warn"> · report not yet read</span> : null}
                  </p>
                  {helper.files?.length ? <p className="truncate font-mono text-xs text-ink-400">Owns {helper.files.join(', ')}</p> : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {helper.report ? (
                    <IconButton icon={FileText} label={reportOpen ? 'Hide report' : 'Read report'} tip={reportOpen ? 'Hide report' : 'Read report'} pressed={reportOpen} onClick={() => setOpen(reportOpen ? null : helper.id)} />
                  ) : null}
                  {canAct ? (
                    <IconButton icon={MessageSquare} label="Send a note" tip="Send a note" tone="change" pressed={noteOpen} onClick={() => setNoting(noteOpen ? null : helper.id)} />
                  ) : null}
                  {canAct ? (
                    <IconButton icon={Square} label={`Stop ${helper.id}`} tip="Stop it; its changes stay" tone="stop" busy={busy === helper.id} onClick={() => void act(helper.id, 'stop')} />
                  ) : null}
                </div>
              </div>
              {reportOpen && helper.report ? (
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-ink-900 p-2 font-mono text-xs text-ink-100">{helper.report}</pre>
              ) : null}
              {noteOpen ? (
                <form
                  className="mt-2 flex flex-wrap items-end gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (draft.trim()) void act(helper.id, 'message', draft);
                  }}
                >
                  <label className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="text-ink-400">Note for {helper.id}</span>
                    <input
                      value={draft}
                      onChange={(event) => setDraft(event.target.value)}
                      maxLength={4000}
                      className="min-h-9 min-w-0 rounded-md border border-ink-700 bg-ink-950 px-2 text-ink-100"
                    />
                  </label>
                  <Button type="submit" tone="go" busy={busy === helper.id} disabled={!draft.trim()}>
                    Send
                  </Button>
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
