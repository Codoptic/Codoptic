/**
 * What `codoptic runs` shows, and how a run is named on the command line. The state words are the Runs page's words
 * (components/runs/RunState.tsx); keep the two lists in step.
 */
import { EXIT } from './exec';
import { RunCommandError, type BoardRun } from './runClient';
import { ago, clip, stripControl, type Style } from './terminalSafe';

/** The Runs page's words for each state, in the same order. A run that waits for a person reads "Needs you" first. */
const WORDS: Record<string, string> = {
  working: 'Working',
  waiting: 'Needs you',
  queued: 'Queued',
  blocked: 'Waiting for the model',
  done: 'Done',
  look: 'Check the result',
  failed: 'Failed',
  stopped: 'Stopped',
  interrupted: 'Interrupted',
  asleep: 'Asleep',
};

const FINISHED_LATELY_MS = 24 * 60 * 60 * 1000;
const FINISHED_SHOWN = 10;

/** The word for a run, as the Runs page shows it: waiting for an approval wins over the run's own state. */
export function stateWord(run: BoardRun): { key: string; word: string } {
  const key = run.approvals.length ? 'waiting' : run.state === 'done' && run.needsLook ? 'look' : run.state;
  return { key, word: WORDS[key] ?? key };
}

/** The short id: the first seven characters of the id's random part, as git shortens a commit. */
export function shortRunId(runId: string): string {
  return (runId.split(':').pop() ?? runId).slice(0, 7);
}

/** Runs that need a person first, then the ones still going, then the finished ones of the last day (newest first, a few). */
export function selectRuns(runs: BoardRun[], now: number): BoardRun[] {
  const rank = (run: BoardRun): number => (run.approvals.length ? 0 : run.live ? 1 : 2);
  const live = runs.filter((run) => run.live || run.approvals.length);
  const finished = runs
    .filter((run) => !run.live && !run.approvals.length && now - (run.endedAt ?? run.updatedAt) <= FINISHED_LATELY_MS)
    .sort((a, b) => (b.endedAt ?? b.updatedAt) - (a.endedAt ?? a.updatedAt))
    .slice(0, FINISHED_SHOWN);
  return [...live.sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt), ...finished];
}

export function runName(run: BoardRun): string {
  return clip(run.name || run.title || 'Untitled run', 60);
}

/** One line for a run: state, short id, name, project and age, and the first thing it waits for. */
export function runLine(run: BoardRun, style: Style, now: number): string {
  const { key, word } = stateWord(run);
  const tone = key === 'waiting' || key === 'look' || key === 'blocked' || key === 'interrupted' ? style.yellow : key === 'failed' ? style.red : key === 'working' ? style.cyan : key === 'done' ? style.green : style.dim;
  const waiting = run.approvals[0];
  const need = waiting ? `  ${style.yellow(`waiting: ${clip(waiting.tool.replace(/_/g, ' '), 40)} (codoptic approve ${shortRunId(run.runId)})`)}` : '';
  const project = clip(run.projectName || '', 40);
  return `${tone(word.padEnd(22))} ${style.bold(shortRunId(run.runId))}  ${runName(run)}  ${style.dim(`${project} · ${ago(run.updatedAt, now)}`)}${need}`;
}

/** The same facts as JSON. Every string from a run is stripped of control sequences, as the text output does. */
export function runsJson(runs: BoardRun[], now: number): unknown[] {
  return runs.map((run) => {
    const { key, word } = stateWord(run);
    return {
      runId: stripControl(run.runId),
      shortId: shortRunId(run.runId),
      state: key,
      word,
      live: run.live,
      name: runName(run),
      project: stripControl(run.projectName || ''),
      projectRoot: stripControl(run.projectRoot || ''),
      startedAt: run.startedAt,
      updatedAt: run.updatedAt,
      waitingFor: run.approvals.map((approval) => ({ approvalId: stripControl(approval.id), tool: stripControl(approval.tool), atMac: approval.atMac })),
      age: ago(run.updatedAt, now),
    };
  });
}

/**
 * The run a command means. A full id, or any unique start of one (the short id, or the start of the full id), as git
 * takes a commit. Several matches list themselves and fail; none fails with the way to list them.
 */
export function resolveRun(runs: BoardRun[], query: string): BoardRun {
  const wanted = stripControl(query).trim().toLowerCase();
  if (!/^[\w:.-]{1,80}$/.test(wanted)) throw new RunCommandError(`"${clip(query, 40)}" is not a run id. List the runs with: codoptic runs`, EXIT.usage);
  const matches = runs.filter((run) => {
    const id = run.runId.toLowerCase();
    if (id === wanted) return true;
    if (wanted.length < 3) return false;
    return id.startsWith(wanted) || (id.split(':').pop() ?? '').startsWith(wanted);
  });
  if (matches.length === 1) return matches[0]!;
  if (!matches.length) throw new RunCommandError(`No run starts with "${clip(query, 40)}". List the runs with: codoptic runs`, EXIT.usage);
  const listed = matches.map((run) => `  ${shortRunId(run.runId)}  ${runName(run)}`).join('\n');
  throw new RunCommandError(`"${clip(query, 40)}" matches ${matches.length} runs. Use a longer id:\n${listed}`, EXIT.usage);
}
