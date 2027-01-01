/**
 * The improve-by-number loop. Each round: an agent changes a try (its own folder, from the best version); the try's measure
 * files are checked; the project's own checks must pass; then the best and the try are measured in alternating order in the
 * same window, and the keep rule decides. A kept change becomes the new best; nothing is merged or pushed.
 *
 * Everything outside the loop's own folders goes through LoopPorts, so the rules are tested with a scripted stand-in and the
 * git adapter is tested separately. The loop never writes to the person's project folder.
 */
import { decideKeep, median, type Direction, type KeepDecision } from './keepRule';
import { checkTryCopies, measureViolations, restoreFrozen, verifyFrozen, type FrozenProblem } from './frozen';
import type { MeasureRun } from './measure';
import { saveState, TERMINAL, type LoopState, type LoopStatus, type RoundRecord, type RoundStatus } from './state';
import { sleptBetween } from '../code-space/runtime/macSleep';

/** A measure that the Mac slept through is thrown away and measured again, up to this many tries. Not counted against the change. */
const SLEEP_ATTEMPTS = 3;

/**
 * The agent could not start for a reason only the person can fix (no key, model not found, no credit). The loop stops at once as
 * "needs you"; it is not an outage, so nothing waits. Starting again goes on from the same place.
 */
export class PersonNeeded extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PersonNeeded';
  }
}

export interface AgentContext {
  round: number;
  /** Ideas already tried and why they failed. The agent must not try them again. */
  ruledOut: Array<{ idea: string; reason: string }>;
  bestMedian: number;
  direction: Direction;
}

export interface LoopPorts {
  /** Absolute path of a loop folder, from its name. Deterministic, so a crash can still clean it up. */
  pathOf(name: string): string;
  /** The commit the project is at now. */
  head(): Promise<string>;
  /** Creates a detached folder at a commit. */
  makeFolder(name: string, commit: string): Promise<void>;
  /** Removes a folder by name. Its branch, if any, stays. */
  removeFolder(name: string): Promise<void>;
  /** Moves a folder to a commit. */
  moveFolder(name: string, commit: string): Promise<void>;
  /** Files the folder changed compared with a commit. */
  changedFiles(folder: string, fromCommit: string): Promise<string[]>;
  /** The diff text for the checker, from a commit. */
  diffText(folder: string, fromCommit: string): Promise<string>;
  /** Commits the folder's changes. Returns the new commit, or null when nothing changed. */
  commitFolder(folder: string, message: string): Promise<string | null>;
  /** Names a commit with a branch, so the person can review it. */
  nameBranch(branch: string, commit: string): Promise<void>;
  /** The project's checks, run in a folder. `outage` means they could not run at all, which is not the same as failing. */
  runChecks(folder: string): Promise<{ ok: boolean; detail: string; outage?: boolean }>;
  /** The agent's change in a folder. Throwing means the agent stopped: an outage, not a result. */
  agent(folder: string, context: AgentContext): Promise<{ idea: string; runId?: string }>;
  /** One measure run in a folder. */
  measure(folder: string, options: { signal: AbortSignal; sandbox: { protectProject: boolean } }): Promise<MeasureRun>;
  /**
   * The checker reads a kept change once and says whether it makes the program better or only the number. Null when no checker
   * is set up: the round then says it was not read.
   */
  judge?(diff: string, idea: string): Promise<{ realGain: boolean; reason: string } | null>;
  now(): number;
}

export interface RunOptions {
  signal: AbortSignal;
  /** Saves the state. Defaults to the state folder (saveState). */
  persist?: (state: LoopState) => Promise<void>;
}

const BATCH = 5;
const CONSECUTIVE_MEASURE_ERRORS = 3;
const MIN_KINDS_BEFORE_NO_GAIN_STOP = 3;

/**
 * Runs the loop from a saved state and returns the final state. A finished loop returns at once. A paused loop resumes here.
 * Every change is saved as it happens, so a crash loses at most the round in progress.
 */
export async function runImprove(input: LoopState, ports: LoopPorts, options: RunOptions): Promise<LoopState> {
  const persist = options.persist ?? ((s: LoopState) => saveState(s, ports.now()));
  const { signal } = options;
  let state: LoopState = { ...input, rounds: [...input.rounds], ruledOut: [...input.ruledOut] };
  if (TERMINAL.includes(state.status)) return state;
  const frozen = state.frozen;
  if (!frozen) return finish('failed', 'No measure files are frozen, so nothing can be judged. Start the loop again.');
  const { settings } = state;
  // The measure runs at the same access level as the run's own commands: sandboxed, with the project's steering files held.
  const measureSandbox = { protectProject: settings.protectProject ?? true };
  let measureErrorsInARow = 0;

  async function save(patch: Partial<LoopState> = {}): Promise<void> {
    state = { ...state, ...patch, updatedAt: ports.now() };
    await persist(state);
  }
  async function finish(status: LoopStatus, note: string): Promise<LoopState> {
    await save({ status, note, owner: null });
    return state;
  }
  const reachesTarget = (value: number) => settings.target !== undefined && (settings.direction === 'lower' ? value <= settings.target : value >= settings.target);
  /** The starting version measured again, for a target it is believed to meet. Null when the runs do not confirm it. */
  async function confirmTarget(): Promise<{ median: number; count: number } | null> {
    const confirm: number[] = [];
    for (let i = 0; i < settings.runsPerMeasure && !signal.aborted; i += 1) {
      const run = await ports.measure(bestDir(), { signal, sandbox: measureSandbox });
      if (run.ok) confirm.push(run.value!);
    }
    if (!confirm.length) return null;
    const confirmedMedian = median(confirm);
    return reachesTarget(confirmedMedian) ? { median: confirmedMedian, count: confirm.length } : null;
  }

  const bestName = `${settings.id}-best`;
  const bestDir = () => ports.pathOf(bestName);
  const tryName = (round: number) => `${settings.id}-try-${round}`;
  const guard = async (folder: string): Promise<FrozenProblem[]> => [
    ...(await verifyFrozen(frozen, settings.command)),
    ...(await checkTryCopies(frozen, folder)),
  ];

  // The start: the best version is the starting commit. Its checks must pass and its runs give the starting number.
  // A loop that stopped before its starting number was saved takes it again, from the same commit.
  if (!state.best || !state.start) {
    const commit = state.start?.commit ?? state.best?.commit ?? (await ports.head());
    await ports.makeFolder(bestName, commit);
    await restoreFrozen(frozen, bestDir());
    await save({ status: 'running', note: 'Measuring the starting version.', best: { commit, branch: '', runs: [], median: 0 } });
    if (settings.checksCommand) {
      const checks = await ports.runChecks(bestDir());
      if (checks.outage) return finish('paused', `The checks could not run before any change: ${checks.detail}. Nothing was changed.`);
      if (!checks.ok) return finish('stuck', `The project's own checks fail before any change, so no gain can be trusted: ${checks.detail}`);
    }
    const runs: number[] = [];
    // The first measure is working time: each run that finished counts against the limit.
    let startWorkMs = 0;
    for (let i = 0; i < settings.runsPerMeasure; i += 1) {
      const problems = await guard(bestDir());
      if (problems.length) return finish('tampered', `A measure file changed before the first measure: ${problems.map((p) => p.rel).join(', ')}.`);
      const began = ports.now();
      const run = await ports.measure(bestDir(), { signal, sandbox: measureSandbox });
      if (run.stopped) return finish('stopped', 'Stopped during the first measure.');
      if (!run.ok) return finish('stuck', `The measure fails on the starting version, so there is nothing to compare: ${run.error}`);
      startWorkMs += Math.max(0, ports.now() - began);
      runs.push(run.value!);
    }
    const startMedian = median(runs);
    await save({
      start: { commit, runs, median: startMedian },
      best: { commit, branch: '', runs, median: startMedian },
      usedMs: state.usedMs + startWorkMs,
      note: `Starting point: median ${startMedian} over ${runs.length} runs.`,
    });
    // A target the starting version already meets is believed only after more runs of it: then no try is needed.
    if (settings.target !== undefined && reachesTarget(startMedian)) {
      const confirmed = await confirmTarget();
      if (confirmed) return finish('met', `Target ${settings.target} was already reached at the start: median ${confirmed.median} over ${confirmed.count} more runs. No change was needed.`);
    }
    // Lower is better and every run already gives 0: nothing can be seen to get better. Starting at 0 is fine when higher is better.
    if (settings.direction === 'lower' && runs.every((value) => value === 0)) {
      return finish('stuck', 'Every run already gives 0, and lower is better, so no gain could be seen. If this is a time, the measure is too coarse to tell: make it print a finer number, or measure a longer run.');
    }
  } else {
    // Going on after a pause or a restart: the best version's folder is made again from its commit, as it may be gone or half moved.
    await ports.makeFolder(bestName, state.best.commit);
    await restoreFrozen(frozen, bestDir());
  }

  for (;;) {
    if (signal.aborted) return finish('stopped', 'Stopped by the person. The best version is kept on its branch.');
    if (state.usedMs >= settings.timeLimitMs) return finish('out_of_time', `The time limit of ${Math.round(settings.timeLimitMs / 60000)} minutes was reached.`);
    if (settings.maxRounds !== undefined && state.rounds.length >= settings.maxRounds) return finish('out_of_rounds', `The round limit of ${settings.maxRounds} was reached.`);

    // The stop rule: no kept change for a run of rounds, and at least three kinds of idea tried before giving up.
    let streak = 0;
    for (let i = state.rounds.length - 1; i >= 0 && state.rounds[i]!.status !== 'kept'; i -= 1) if (state.rounds[i]!.status !== 'lost') streak += 1;
    const kinds = new Set(state.rounds.filter((r) => r.status !== 'lost').map((r) => r.idea.trim().toLowerCase())).size;
    if (streak >= settings.noGainRounds && kinds >= MIN_KINDS_BEFORE_NO_GAIN_STOP) {
      return finish('stuck', `No kept change in the last ${streak} rounds, after ${kinds} kinds of idea. Failed ideas are listed so they are not tried again.`);
    }

    const round = state.rounds.length + 1;
    const name = tryName(round);
    const folder = ports.pathOf(name);
    const roundStart = ports.now();
    // The last moment something in this round worked. A round that ends in an outage counts as working time only up to here.
    let workedAt = roundStart;
    const workedMs = () => Math.max(0, workedAt - roundStart);
    const best = state.best!;
    // Recorded before the folder exists, so a restart can remove it by name.
    await save({ status: 'running', running: { round, dir: name, idea: '', startedAt: roundStart } });
    await ports.makeFolder(name, best.commit);

    // Ends the round with one record. Ideas that did not work are ruled out, so they are not tried again.
    const endRound = async (status: RoundStatus, reason: string, idea: string, extra: Partial<RoundRecord> = {}) => {
      // The round's run, when the agent ran: the goal's table opens it from here.
      const record: RoundRecord = { n: round, idea, status, reason, files: [], at: ports.now(), ...(tryRunId ? { runId: tryRunId } : {}), ...extra };
      const ruledOut = status !== 'kept' && idea ? [...state.ruledOut, { idea, reason }] : state.ruledOut;
      await save({ rounds: [...state.rounds, record], ruledOut, running: null, usedMs: state.usedMs + Math.max(0, ports.now() - roundStart) });
    };

    // The agent's change. An agent that stops is an outage: the try is removed and the loop pauses. Nothing counts against the change.
    let idea: string;
    let tryRunId: string | undefined;
    try {
      ({ idea, runId: tryRunId } = await ports.agent(folder, { round, ruledOut: state.ruledOut, bestMedian: best.median, direction: settings.direction }));
      workedAt = ports.now();
    } catch (error) {
      await ports.removeFolder(name);
      await save({ running: null, usedMs: state.usedMs + workedMs() });
      const message = (error as Error).message ?? '';
      const clipped = message.replace(/\s+/g, ' ').trim().slice(0, 160);
      if (error instanceof PersonNeeded && !signal.aborted) return finish('needs_you', `${error.message} Nothing was kept. Start the goal again to go on.`);
      // A run the person stopped may report an error as it ends: that is a stop, not an outage, so it does not start again.
      if (signal.aborted) return finish('stopped', `Stopped during round ${round}. Nothing was kept.`);
      // Said the way a goal says an outage (the same words), so the wait reads the same on both pages.
      return finish('paused', `The model provider cannot answer (${clipped}). Nothing was kept.`);
    }
    await save({ running: { round, dir: name, idea, startedAt: roundStart } });
    if (signal.aborted) return finish('stopped', `Stopped during round ${round}. Its unfinished change is not kept.`);

    // A change to a measure file is refused before anything is measured. Its diff is not kept.
    const changed = await ports.changedFiles(folder, best.commit);
    const violations = await measureViolations(frozen, folder, changed);
    if (violations.length > 0) {
      const files = violations.map((v) => v.rel);
      await ports.removeFolder(name);
      await endRound('refused', `The change edited the measure (${files.join(', ')}). It was not measured.`, idea, { files });
      continue;
    }
    // A run that changed no file: nothing was measured, since the number cannot have moved. The stop rule still applies to it.
    if (changed.length === 0) {
      // The frozen copies are still checked: a run that wrote into them is a tampering, whatever it changed in the try.
      const tampered = await guard(folder);
      if (tampered.length) {
        await ports.removeFolder(name);
        const detail = tampered.map((t) => `${t.rel} (${t.reason})`).join('; ');
        return finish('tampered', `A measure file changed during round ${round}: ${detail}. The loop stopped. Nothing after the last good check is kept.`);
      }
      await ports.removeFolder(name);
      await endRound('no_change', 'No change was made. Not measured: the number cannot have moved.', idea);
      continue;
    }
    // The frozen measure files are written into the try, so the measure runs on the frozen bytes only.
    await restoreFrozen(frozen, folder);

    if (settings.checksCommand) {
      const checks = await ports.runChecks(folder);
      if (checks.outage) {
        await ports.removeFolder(name);
        await save({ running: null, usedMs: state.usedMs + workedMs() });
        return finish('paused', `The checks could not run in round ${round}: ${checks.detail}. Nothing was kept.`);
      }
      if (!checks.ok) {
        await ports.removeFolder(name);
        await endRound('checks_failed', `The project's own checks fail with this change: ${checks.detail}`, idea, { files: changed });
        continue;
      }
      workedAt = ports.now();
    }

    // Measure the best and the try in turns, in the same window. Frozen files are checked before each run.
    const bestRuns: number[] = [];
    const trialRuns: number[] = [];
    const flags: { tampered: FrozenProblem[]; stopped: boolean; measureError: string | null; slept: boolean } = { tampered: [], stopped: false, measureError: null, slept: false };
    const measureOnce = async (target: 'best' | 'trial'): Promise<boolean> => {
      const dir = target === 'best' ? bestDir() : folder;
      for (let attempt = 0; attempt < SLEEP_ATTEMPTS; attempt += 1) {
        const problems = await guard(dir);
        if (problems.length) {
          flags.tampered = problems;
          return false;
        }
        const began = ports.now();
        const run = await ports.measure(dir, { signal, sandbox: measureSandbox });
        if (run.stopped) {
          flags.stopped = true;
          return false;
        }
        // The Mac slept during this measure: its time was not work, so the run is thrown away and measured again.
        if (sleptBetween(began, ports.now()) > 0) continue;
        if (run.ok) workedAt = ports.now();
        if (!run.ok) {
          // A failure of the best version is an outage of the measure, not a result about the change.
          flags.measureError = target === 'best' ? `The measure failed on the best version: ${run.error}` : `The measure failed on this change: ${run.error}`;
          return false;
        }
        (target === 'best' ? bestRuns : trialRuns).push(run.value!);
        return true;
      }
      flags.slept = true;
      return false;
    };
    const pair = async (turn: number): Promise<boolean> => {
      const first: 'best' | 'trial' = turn % 2 === 0 ? 'best' : 'trial';
      const second = first === 'best' ? 'trial' : 'best';
      return (await measureOnce(first)) && (await measureOnce(second));
    };

    let turn = 0;
    let complete = true;
    for (let i = 0; i < settings.runsPerMeasure && complete; i += 1, turn += 1) complete = await pair(turn);
    let decision: KeepDecision | null = null;
    while (complete) {
      decision = decideKeep({ best: bestRuns, trial: trialRuns, direction: settings.direction, final: bestRuns.length >= settings.maxRuns });
      if (decision.verdict !== 'more' || bestRuns.length >= settings.maxRuns) break;
      const add = Math.min(BATCH, settings.maxRuns - bestRuns.length);
      for (let i = 0; i < add && complete; i += 1, turn += 1) complete = await pair(turn);
    }

    // The frozen files are checked once more after the last measure, before anything can be kept.
    if (!flags.tampered.length && !flags.stopped && flags.measureError === null && decision) {
      const closing = [...(await guard(bestDir())), ...(await guard(folder))];
      if (closing.length) flags.tampered = closing;
    }
    if (flags.tampered.length) {
      const detail = flags.tampered.map((t) => `${t.rel} (${t.reason})`).join('; ');
      return finish('tampered', `A measure file changed during round ${round}: ${detail}. The loop stopped. Nothing after the last good check is kept.`);
    }
    if (flags.stopped) return finish('stopped', `Stopped during round ${round}'s measure. Its unfinished change is not kept.`);
    if (flags.slept) {
      await ports.removeFolder(name);
      await save({ running: null, usedMs: state.usedMs + workedMs() });
      return finish('paused', `The Mac slept during every try at round ${round}'s measure, so those measures were thrown away. Nothing was kept; resume when the Mac is awake.`);
    }
    if (flags.measureError !== null || !decision) {
      await ports.removeFolder(name);
      // The measure of the best version is an outage: the loop pauses. A failure on the change counts against it.
      if (flags.measureError?.startsWith('The measure failed on the best')) {
        await save({ running: null, usedMs: state.usedMs + workedMs() });
        return finish('paused', `${flags.measureError}. Nothing was kept; resume when the measure works.`);
      }
      measureErrorsInARow += 1;
      await endRound('measure_failed', `${flags.measureError ?? 'No comparison was made'}. Not kept.`, idea, { files: changed, bestRuns, trialRuns });
      if (measureErrorsInARow >= CONSECUTIVE_MEASURE_ERRORS) {
        return finish('stuck', `The measure failed ${CONSECUTIVE_MEASURE_ERRORS} rounds in a row on a change, so the loop stopped.`);
      }
      continue;
    }
    measureErrorsInARow = 0;

    const base = {
      files: changed,
      bestRuns,
      trialRuns,
      bestMedian: decision.bestMedian,
      trialMedian: decision.trialMedian,
      gain: decision.gain,
      spread: decision.spread,
    };
    if (decision.verdict !== 'keep') {
      await ports.removeFolder(name);
      await endRound('discarded', decision.reason, idea, base);
      continue;
    }

    // The checker reads a kept change once: a gain that is only the number (a special case, a cached answer, skipped work) is not kept.
    let readNote = 'The checker did not read this change.';
    if (ports.judge) {
      const verdict = await ports.judge(await ports.diffText(folder, best.commit), idea);
      if (verdict && !verdict.realGain) {
        await ports.removeFolder(name);
        await endRound('discarded', `Only the number changed, not the program: ${verdict.reason}`, idea, base);
        continue;
      }
      if (verdict) readNote = `The checker read it: ${verdict.reason}`;
    }

    const commit = await ports.commitFolder(folder, `Improve: ${idea || `round ${round}`}`);
    if (!commit) {
      await ports.removeFolder(name);
      await endRound('discarded', 'The change left no difference in any file. Not kept.', idea, base);
      continue;
    }
    const branch = `improve/${settings.id}/${round}`;
    await ports.nameBranch(branch, commit);
    await ports.moveFolder(bestName, commit);
    await restoreFrozen(frozen, bestDir());
    await ports.removeFolder(name);
    await save({ best: { commit, branch, runs: trialRuns, median: decision.trialMedian } });
    await endRound('kept', `${decision.reason} ${readNote}`, idea, { ...base, commit, branch });

    // Reaching the target is believed only after more runs of the kept version.
    if (settings.target !== undefined) {
      const reached = settings.direction === 'lower' ? decision.trialMedian <= settings.target : decision.trialMedian >= settings.target;
      if (reached) {
        const confirmed = await confirmTarget();
        if (confirmed) return finish('met', `Target ${settings.target} reached and confirmed: median ${confirmed.median} over ${confirmed.count} more runs.`);
      }
    }
  }
}
