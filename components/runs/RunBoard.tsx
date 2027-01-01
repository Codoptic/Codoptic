'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, BookOpen, CalendarClock, CircleAlert, FileSearch, FilterX, GitCompare, GitPullRequest, ListChecks, RotateCw, Search, WifiOff } from 'lucide-react';
import { DeliveryBoard } from './DeliveryBoard';
import { PauseAllSwitch } from './PauseAllSwitch';
import { IconButton, Segmented, field } from '@/components/ui';
import { ComparisonsPanel } from './Comparisons';
import { FinishedRuns, RunGroup, type Act } from './RunList';
import { ReviewsPanel } from './Reviews';
import { ResearchPanel } from '@/components/research/ResearchPanel';
import { ScheduledRuns } from './ScheduledRuns';
import { LearningPanel } from './LearningPanel';
import { LoadingRows, StatePanel } from './StatePanel';
import { readBoard, readProjects, type Board, type ProjectChoice } from './runsApi';
import { RUN_FILTERS, clock, comparisonNeedsDecision, isFinished, isWorking, matchesFilter, matchesQuery, needsYou, reviewNeedsLook, type RunFilter } from './runsView';
import { isOffline } from '@/lib/code-space/client/networkWake';

/** How often the board is read while something is going on, and while nothing is. */
const BUSY_MS = 3_000;
const IDLE_MS = 15_000;

type Tab = 'runs' | 'schedules' | 'reviews' | 'comparisons' | 'lessons' | 'research' | 'issues';

const hasActivity = (board: Board) =>
  board.runs.some((run) => run.live) ||
  board.reviews.some((review) => review.state === 'working') ||
  board.comparisons.some((comparison) => comparison.tries.some((item) => item.state === 'queued' || item.state === 'working'));

/**
 * Runs, schedules, research, reviews, model comparisons and lessons in one place. Each tab says how many items need the person.
 * Runs: what needs you, what is working now, then what has finished, by day.
 */
export function RunBoard() {
  const [tab, setTab] = useState<Tab>('runs');
  // A link can open one of the tabs, such as /runs#comparisons, or one review in its tab (/runs#reviews/<id>).
  useEffect(() => {
    const open = () => {
      const asked = window.location.hash.slice(1).split('/')[0]!;
      if (['schedules', 'reviews', 'comparisons', 'lessons', 'research', 'issues'].includes(asked)) setTab(asked as Tab);
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, []);
  const [board, setBoard] = useState<Board | null>(null);
  // A round's row opens here by its run id (#run-<id>): the row is brought into view once, when the board first has it (V2 point 5).
  const brought = useRef('');
  useEffect(() => {
    const hash = typeof window === 'undefined' ? '' : decodeURIComponent(window.location.hash.slice(1));
    if (!board || !hash.startsWith('run-') || brought.current === hash) return;
    const row = document.getElementById(hash);
    if (!row) return;
    brought.current = hash;
    row.scrollIntoView({ block: 'center' });
    row.classList.add('ring-1', 'ring-accent', 'rounded-md');
  }, [board]);
  const [now, setNow] = useState(() => Date.now());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectChoice[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [online, setOnline] = useState(() => !isOffline());
  const [filter, setFilter] = useState<RunFilter>('all');
  const [query, setQuery] = useState('');
  const [projectName, setProjectName] = useState('all');
  const [scheduleAttention, setScheduleAttention] = useState(0);
  const [lessonAttention, setLessonAttention] = useState(0);
  const [researchAttention, setResearchAttention] = useState(0);
  const delay = useRef(IDLE_MS);
  // Each read gets a number. An answer from an older read that arrives after a newer one is dropped, so the board never goes back.
  const issued = useRef(0);
  const applied = useRef(0);

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  // One read at a time, the next one booked after it answers. A hidden page is not read at all.
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const load = async () => {
      window.clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      const mine = ++issued.current;
      const read = await readBoard();
      if (cancelled || mine < applied.current) return;
      applied.current = mine;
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
    const up = () => {
      setOnline(true);
      refresh();
    };
    const down = () => setOnline(!isOffline());
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, [refresh]);

  useEffect(() => {
    let cancelled = false;
    void readProjects().then((read) => {
      if (!cancelled) setProjects(read);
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

  const runs = board?.runs ?? [];
  const projectNames = [...new Set(runs.map((run) => run.projectName))].sort();
  const visible = runs.filter((run) => (projectName === 'all' || run.projectName === projectName) && matchesFilter(run, filter) && matchesQuery(run, query));
  const waiting = visible.filter(needsYou);
  const working = visible.filter(isWorking);
  const finished = visible.filter(isFinished);
  const filtering = filter !== 'all' || query.trim() !== '' || projectName !== 'all';
  const clearFilters = () => {
    setFilter('all');
    setQuery('');
    setProjectName('all');
  };

  const counts: Record<Tab, number> = {
    runs: runs.filter(needsYou).length,
    schedules: scheduleAttention,
    // Issues count what needs a yes or a fix on the Issues page; they are read there, not here.
    issues: 0,
    reviews: board?.reviews.filter(reviewNeedsLook).length ?? 0,
    comparisons: board?.comparisons.filter(comparisonNeedsDecision).length ?? 0,
    lessons: lessonAttention,
    research: researchAttention,
  };

  const reading = board === null && !loadError;

  const runsTab = () => {
    if (board === null) {
      if (!online) {
        return (
          <StatePanel Icon={WifiOff} title="Codoptic is not reachable">
            The board comes from Codoptic running on this Mac. Check that it is still running, then try again. It refreshes on its own once the connection is back.
          </StatePanel>
        );
      }
      if (loadError) {
        return (
          <StatePanel Icon={CircleAlert} tone="danger" title="The board could not be read" action={<IconButton icon={RotateCw} tone="warn" label="Try again" tip="Try again" onClick={refresh} />}>
            {loadError}
          </StatePanel>
        );
      }
      return <LoadingRows label="Loading the board" />;
    }
    if (runs.length === 0) {
      return (
        <StatePanel Icon={Activity} title="Nothing is running">
          Start a task in Code, and it shows here while it works.
        </StatePanel>
      );
    }
    return (
      <div className="space-y-8">
        {!online && (
          <p role="status" className="flex items-center gap-2 text-[13px] text-warn">
            <WifiOff size={16} aria-hidden className="shrink-0" />
            <span>Offline. Last updated {clock(now)}. Times and states stop changing until the connection is back.</span>
          </p>
        )}
        {loadError && (
          <StatePanel Icon={CircleAlert} tone="danger" title="The board could not be refreshed" action={<IconButton icon={RotateCw} tone="warn" label="Try again" tip="Try again" onClick={refresh} />}>
            {loadError} The list below is the last one read.
          </StatePanel>
        )}
        {visible.length === 0 ? (
          <StatePanel Icon={Search} title="No runs match these filters" action={<IconButton icon={FilterX} label="Clear filters" tip="Clear filters" onClick={clearFilters} />} />
        ) : (
          <>
            <RunGroup title="Needs you" runs={waiting} now={now} busy={busy} act={act} />
            <RunGroup title="Working now" empty={filter === 'all' || filter === 'working' ? 'Nothing is running. Start a task in Code.' : undefined} runs={working} now={now} busy={busy} act={act} />
            <FinishedRuns runs={finished} now={now} busy={busy} act={act} />
          </>
        )}
        {filtering && visible.length > 0 && (
          <p className="text-[13px] text-ink-400">
            Showing {visible.length} of {runs.length} runs. <IconButton icon={FilterX} size="sm" label="Clear filters" tip="Clear filters" onClick={clearFilters} />
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="h-full overflow-y-auto bg-ink-950 text-ink-100">
      <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-[22px] font-semibold leading-8">Runs</h1>
            <p className="text-[13px] text-ink-400">{board ? board.slots.limit ? `${board.slots.used} of ${board.slots.limit} run slots in use` : `${board.slots.used} ${board.slots.used === 1 ? 'run' : 'runs'} working` : reading ? 'Reading the board…' : 'The board is not available'}</p>
          </div>
          <PauseAllSwitch />
        </header>

        <Segmented
          as="tabs"
          label="Runs sections"
          value={tab}
          onChange={setTab}
          className="max-w-full"
          options={[
            { id: 'runs', label: 'Runs', icon: Activity, count: counts.runs },
            { id: 'schedules', label: 'Schedules', icon: CalendarClock, count: counts.schedules },
            { id: 'research', label: 'Research', icon: FileSearch, count: counts.research },
            { id: 'reviews', label: 'Reviews', icon: ListChecks, count: counts.reviews },
            { id: 'comparisons', label: 'Comparisons', icon: GitCompare, count: counts.comparisons },
            { id: 'lessons', label: 'Lessons', icon: BookOpen, count: counts.lessons },
            { id: 'issues', label: 'Issues', icon: GitPullRequest, count: counts.issues },
          ]}
        />

        {actionError && (
          <StatePanel Icon={CircleAlert} tone="danger" title="That did not work">
            {actionError}
          </StatePanel>
        )}

        {tab === 'runs' && (
          <div className="space-y-6">
            {board !== null && runs.length > 0 && (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <div className="relative min-w-0 flex-1 basis-56">
                    <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
                    <input type="search" aria-label="Search runs" placeholder="Search runs" value={query} onChange={(event) => setQuery(event.target.value)} className={`${field} min-h-10 pl-9`} />
                  </div>
                  {projectNames.length > 1 && (
                    <div className="w-full sm:w-56">
                      <select aria-label="Project" value={projectName} onChange={(event) => setProjectName(event.target.value)} className={`${field} min-h-10`}>
                        <option value="all">All projects</option>
                        {projectNames.map((name) => (
                          <option key={name} value={name}>{name}</option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
                <Segmented as="radio" label="Show runs" value={filter} onChange={setFilter} options={RUN_FILTERS.map((item) => ({ id: item.id, label: item.label }))} className="max-w-full" />
              </div>
            )}
            {runsTab()}
          </div>
        )}
        {tab === 'schedules' && <ScheduledRuns projects={projects} onAttention={setScheduleAttention} />}
        {tab === 'research' && <ResearchPanel onAttention={setResearchAttention} />}
        {tab === 'issues' && <DeliveryBoard projects={projects} />}
        {tab === 'reviews' && <ReviewsPanel reviews={board?.reviews ?? null} loading={reading} projects={projects} busy={busy} act={act} onStarted={refresh} />}
        {tab === 'comparisons' && <ComparisonsPanel comparisons={board?.comparisons ?? null} loading={reading} projects={projects} busy={busy} act={act} onStarted={refresh} />}
        {tab === 'lessons' && <LearningPanel projects={projects} onAttention={setLessonAttention} />}
      </div>
    </div>
  );
}
