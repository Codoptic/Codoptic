'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ComparisonItem } from './Comparisons';
import { ReviewItem } from './Reviews';
import { ScheduledRuns } from './ScheduledRuns';
import { LearningPanel } from './LearningPanel';
import { RunGroup, isWorking, needsYou, type Act } from './RunList';
import { CompareForm, ReviewForm } from './StartForms';
import { readBoard, readProjects, type Board, type ProjectChoice } from './runsApi';
import { Button } from './ui';

/** How often the board is read while something is going on, and while nothing is. */
const BUSY_MS = 3_000;
const IDLE_MS = 15_000;

const hasActivity = (board: Board) =>
  board.runs.some((run) => run.live) ||
  board.reviews.some((review) => review.state === 'working') ||
  board.comparisons.some((comparison) => comparison.tries.some((item) => item.state === 'queued' || item.state === 'working'));

/** Every run, review and comparison in one place: what needs you, what is working, and what has finished. */
export function RunBoard() {
  const [board, setBoard] = useState<Board | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectChoice[]>([]);
  const [form, setForm] = useState<'review' | 'compare' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const delay = useRef(IDLE_MS);

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  // One read at a time, the next one booked after it answers. A hidden page is not read at all.
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const load = async () => {
      window.clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      const read = await readBoard();
      if (cancelled) return;
      if (read.ok) {
        setBoard(read.value);
        setNow(Date.now());
        setLoadError(null);
        delay.current = hasActivity(read.value) ? BUSY_MS : IDLE_MS;
      } else {
        setLoadError(read.error);
        delay.current = IDLE_MS;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(load, delay.current);
    };
    void load();
    document.addEventListener('visibilitychange', load);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [tick]);

  useEffect(() => {
    let cancelled = false;
    void readProjects().then((read) => {
      if (!cancelled && read.ok) setProjects(read.value.projects);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const act: Act = useCallback(
    (key, action, failed) => {
      setBusy(key);
      setActionError(null);
      void action().then((done) => {
        setBusy(null);
        if (!done.ok) setActionError(`${failed} ${done.error}`);
        refresh();
      });
    },
    [refresh],
  );

  const started = () => {
    setForm(null);
    refresh();
  };

  const runs = board?.runs ?? [];
  const waiting = runs.filter(needsYou);
  const working = runs.filter(isWorking);
  const finished = runs.filter((run) => !needsYou(run) && !isWorking(run));

  return (
    <div className="h-full overflow-y-auto bg-[var(--rl-ground)] text-[var(--rl-text)]">
      <div className="mx-auto w-full max-w-5xl space-y-8 px-4 py-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[22px] font-semibold">Runs</h1>
            <p className="text-[13px] text-[var(--rl-muted)]">{board ? `${board.slots.used} of ${board.slots.limit} run slots in use` : 'Loading…'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button aria-expanded={form === 'review'} onClick={() => setForm(form === 'review' ? null : 'review')}>
              Review a change
            </Button>
            <Button aria-expanded={form === 'compare'} onClick={() => setForm(form === 'compare' ? null : 'compare')}>
              Compare models
            </Button>
          </div>
        </header>

        {(loadError || actionError) && (
          <p role="alert" className="rounded-md border border-[var(--rl-edit)] px-3 py-2 text-[13px]">
            {actionError ?? `The board could not be read. ${loadError}`}
          </p>
        )}

        {form && (
          <div className="rounded-md border border-[var(--rl-rule)] p-4">
            {projects.length === 0 ? (
              <p className="text-[13px] text-[var(--rl-muted)]">Open a project in Code Space first, then come back here.</p>
            ) : form === 'review' ? (
              <ReviewForm projects={projects} onStarted={started} />
            ) : (
              <CompareForm projects={projects} onStarted={started} />
            )}
          </div>
        )}

        {board && (
          <>
            <RunGroup title="Needs you" runs={waiting} now={now} busy={busy} act={act} />
            <RunGroup title="Working" empty="Nothing is running. Start a task in Code Space." runs={working} now={now} busy={busy} act={act} />
            {board.comparisons.length > 0 && (
              <section aria-label="Model comparisons">
                <h2 className="mb-1 text-[15px] font-semibold">Model comparisons</h2>
                <ul>{board.comparisons.map((comparison) => <ComparisonItem key={comparison.id} comparison={comparison} busy={busy} act={act} />)}</ul>
              </section>
            )}
            {board.reviews.length > 0 && (
              <section aria-label="Reviews">
                <h2 className="mb-1 text-[15px] font-semibold">Reviews</h2>
                <ul>{board.reviews.map((review) => <ReviewItem key={review.id} review={review} busy={busy} act={act} />)}</ul>
              </section>
            )}
            <RunGroup title="Finished" runs={finished} now={now} busy={busy} act={act} />
          </>
        )}
        <LearningPanel projects={projects} />
        <ScheduledRuns projects={projects} />
      </div>
    </div>
  );
}
