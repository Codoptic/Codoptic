/**
 * What the "Watching" list shows: keep-tidy rules, watches, meeting preparation, and tidy-ups from the last 30 days with
 * whether each can still be put back. Read only; the Stop, Pause and Put it back actions are separate.
 */
import path from 'node:path';
import { allRuns, readEntries, type RunMeta } from './tidy/journal';
import { readRules, type KeepTidyRule } from './tidy/keepTidy';
import { UNDO_DAYS } from './tidy/apply';
import { describeSource } from './watchSources';
import { listWatches } from './watches';
import { readSettings } from './settings';

const DAY = 86_400_000;

export interface WatchingRule {
  id: string;
  folder: string;
  /** Plain words: what the rule does. */
  what: string;
  stopped: boolean;
  paused: boolean;
  lastRunAt?: number;
  problem?: string;
}

export interface WatchingWatch {
  id: string;
  title: string;
  what: string;
  enabled: boolean;
  /** Paused by the person: not checked until resumed. */
  paused: boolean;
  lastCheckedAt: number | null;
  problem: string | null;
}

export interface WatchingTidyUp {
  runId: string;
  /** The folder's name, as the person knows it. */
  folder: string;
  at: number;
  status: RunMeta['status'];
  moved: number;
  /** Put back is offered only while the run is within the undo window and not already undone. */
  canPutBack: boolean;
  why: string;
}

export interface WatchingView {
  rules: WatchingRule[];
  watches: WatchingWatch[];
  meetingPrep: { on: boolean; minutesBefore: number };
  tidyUps: WatchingTidyUp[];
}

const ruleWhat = (rule: KeepTidyRule) => `Tidies new files in ${path.basename(rule.root)} about every 15 minutes, using the rules you said yes to.`;

/** The view for one Tic, as of `now`. Rules that cannot be read show the problem, not an empty list. */
export async function watchingView(ticId: string, now: number): Promise<WatchingView> {
  const rules = await readRules().then((items) => items.map((rule): WatchingRule => ({
    id: rule.id,
    folder: rule.root,
    what: ruleWhat(rule),
    stopped: rule.stopped === true,
    paused: rule.paused === true && rule.stopped !== true,
    ...(rule.lastRunAt === undefined ? {} : { lastRunAt: rule.lastRunAt }),
  })), (error: Error) => [{ id: 'rules-problem', folder: '', what: error.message, stopped: false, paused: false, problem: error.message }]);
  const watches = (await listWatches(ticId)).map((watch): WatchingWatch => ({
    id: watch.id,
    title: watch.title,
    what: describeSource(watch.source),
    enabled: watch.enabled,
    paused: !watch.enabled,
    lastCheckedAt: watch.lastCheckedAt,
    problem: watch.error,
  }));
  const settings = await readSettings(ticId);
  const runs = (await allRuns()).filter((meta) => now - (meta.appliedAt ?? meta.startedAt) <= UNDO_DAYS * DAY).sort((a, b) => (b.appliedAt ?? b.startedAt) - (a.appliedAt ?? a.startedAt));
  const tidyUps: WatchingTidyUp[] = [];
  for (const meta of runs) {
    const entries = await readEntries(meta.runId);
    const moved = entries.filter((entry) => entry.t === 'done').length;
    const at = meta.appliedAt ?? meta.startedAt;
    tidyUps.push({
      runId: meta.runId,
      folder: path.basename(meta.root) || meta.root,
      at,
      status: meta.status,
      moved,
      canPutBack: meta.status === 'applied' || meta.status === 'partly-undone',
      why: meta.status === 'undone' ? 'Already put back.' : `Moved ${moved} file${moved === 1 ? '' : 's'}.`,
    });
  }
  return {
    rules,
    watches,
    meetingPrep: { on: settings.meetingPrep?.on === true, minutesBefore: settings.meetingPrep?.minutesBefore ?? 30 },
    tidyUps,
  };
}
