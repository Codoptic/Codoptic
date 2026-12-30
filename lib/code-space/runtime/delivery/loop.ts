import { processShared } from '@/lib/processShared';
import { closeBreakIfFixed, lookAtPullRequest, watchMainOnce, type MainDeps } from './watch';
import { advanceIssueRun, startIssueRun } from './runIssue';
import { decideStart } from './intake';
import { listLedger, updateLedger, type LedgerEntry } from './ledger';
import { currentLabelAdd, type IssueEvent, type IssueSnapshot } from './trust';
import type { DeliveryFile } from './settings';
import type { Read } from './github';
import { isRateLimited } from './github';

/**
 * Looks at each project that has "Start work from issues" on, a few minutes apart. Quiet looks wait longer, and a rate limit
 * waits at least 15 minutes (doubling up to 30). Every look is restart-safe: the ledger on disk decides what has started.
 */
export const ISSUE_POLL_MS = 3 * 60_000;
export const WATCH_POLL_MS = 5 * 60_000;
export const RATE_BACKOFF_MS = 15 * 60_000;
export const MAX_BACKOFF_MS = 30 * 60_000;
/** A start record still "starting" after this long never reached a run: it is marked interrupted, so nothing waits on it for ever. */
export const STARTING_STALE_MS = 10 * 60_000;
const TICK_MS = 60_000;

export interface LoopDeps extends MainDeps {
  listProjects: () => Promise<DeliveryFile[]>;
  issuesWithLabel: (projectRoot: string, label: string) => Promise<Read<IssueSnapshot[]>>;
  eventsOf: (projectRoot: string, issue: number) => Promise<Read<IssueEvent[]>>;
  permissionOf: (projectRoot: string, login: string) => Promise<Read<string | undefined>>;
  /** Whether Pause all is on (no new run starts while it is). */
  paused: () => boolean;
}

interface Gap { nextIssueAt: number; nextWatchAt: number; backoffMs: number }
const state = processShared('delivery.loop', () => ({ running: false, timer: null as ReturnType<typeof setInterval> | null, gaps: new Map<string, Gap>() }));

/** One look at one project. Returns 'rate_limited' when GitHub asked us to wait, so the caller backs off. */
export async function lookAtProject(file: DeliveryFile, deps: LoopDeps): Promise<'rate_limited' | 'ok' | 'off'> {
  if (!file.settings.enabled) return 'off';
  const root = file.projectRoot;
  const gap = state.gaps.get(root) ?? { nextIssueAt: 0, nextWatchAt: 0, backoffMs: ISSUE_POLL_MS };
  const now = deps.now();
  const ledgerNow = await listLedger(root);
  // A start that never reached a run is interrupted, so the issue is not held for ever.
  for (const entry of ledgerNow) {
    if (entry.state === 'starting' && now - entry.updatedAt > STARTING_STALE_MS) {
      await updateLedger(root, entry.key, (current) => ({ ...(current as LedgerEntry), state: 'interrupted', reason: 'The start stopped before its run began. Nothing ran; add the label again to retry.', updatedAt: now }));
    }
  }
  const hold = async (kind: 'rate_limited' | 'ok', wait: number): Promise<'rate_limited' | 'ok'> => {
    state.gaps.set(root, { ...gap, nextIssueAt: now + wait, backoffMs: wait });
    return kind;
  };
  if (now >= gap.nextIssueAt) {
    const issues = await deps.issuesWithLabel(root, file.settings.label);
    if (!issues.ok) {
      if (issues.kind === 'rate_limited') return hold('rate_limited', Math.min(Math.max(gap.backoffMs * 2, RATE_BACKOFF_MS), MAX_BACKOFF_MS));
      return hold('ok', ISSUE_POLL_MS);
    }
    for (const issue of issues.value) {
      if (deps.paused()) break;
      const events = await deps.eventsOf(root, issue.number);
      if (!events.ok) {
        if (events.kind === 'rate_limited' || isRateLimited(events.message)) return hold('rate_limited', RATE_BACKOFF_MS);
        continue;
      }
      const add = currentLabelAdd(events.value, file.settings.label, issue.labels);
      const ledger = await listLedger(root);
      let actorPermission: string | undefined;
      // The actor's permission is only asked for a label that is not already recorded, so a quiet repository costs nothing.
      if (add?.actor && !ledger.some((entry) => entry.key.endsWith(`:${add.id}`))) {
        const permission = await deps.permissionOf(root, add.actor);
        if (!permission.ok) {
          if (permission.kind === 'rate_limited') return hold('rate_limited', RATE_BACKOFF_MS);
          continue;
        }
        actorPermission = permission.value;
      }
      const decision = decideStart({ issue, events: events.value, label: file.settings.label, actorPermission, ledger });
      if (decision.start) {
        await startIssueRun({ projectRoot: root, projectName: file.projectName, label: file.settings.label, issue, decision }, deps);
      } else if (decision.skip && decision.key) {
        await updateLedger(root, decision.key, (current) => current ?? { key: decision.key!, issue: issue.number, title: issue.title.slice(0, 300), url: issue.url, state: 'skipped', reason: `Not started: ${decision.why}.`, startedAt: now, updatedAt: now });
      }
    }
    state.gaps.set(root, { ...gap, nextIssueAt: now + ISSUE_POLL_MS, backoffMs: ISSUE_POLL_MS });
  }
  for (const entry of await listLedger(root)) {
    // Interrupted runs are followed too: a run that finishes after a restart moves on as any other run does.
    if ((entry.state === 'working' || entry.state === 'interrupted') && entry.runId) await advanceIssueRun(root, file.projectName, entry, file.settings.openAs === 'draft', deps, file.settings.showScreenshotsOnPublic);
  }
  if (now >= gap.nextWatchAt) {
    for (const entry of await listLedger(root)) {
      if (entry.state === 'pr_open') await lookAtPullRequest(root, entry, deps, file.settings.watchMain);
      if (file.settings.watchMain && entry.state === 'merged') await watchMainOnce(root, file.projectName, entry, deps);
      if (entry.kind === 'break' && entry.state === 'broken') await closeBreakIfFixed(root, entry, deps);
    }
    state.gaps.set(root, { ...(state.gaps.get(root) ?? gap), nextWatchAt: now + WATCH_POLL_MS });
  }
  return 'ok';
}

/** Looks at every project once. One pass at a time. Nothing runs while Pause all is on. */
export async function runDeliveryPass(deps: LoopDeps): Promise<number> {
  if (state.running) return 0;
  state.running = true;
  let looked = 0;
  try {
    for (const file of await deps.listProjects()) {
      if (deps.paused()) break;
      try {
        await lookAtProject(file, deps);
        looked += 1;
      } catch (error) {
        console.error('[delivery] look failed', error instanceof Error ? error.message : error);
      }
    }
  } finally {
    state.running = false;
  }
  return looked;
}

/** Starts the timer. A restart resumes every project: the ledger says what already started. */
export function startDelivery(deps: LoopDeps): void {
  if (state.timer) return;
  state.timer = setInterval(() => void runDeliveryPass(deps), TICK_MS);
  state.timer.unref?.();
}

