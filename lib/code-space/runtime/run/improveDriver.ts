/**
 * Piece 1 of V2: an improve-by-number goal, run by the real loop (lib/improve/loop.ts) with real ports.
 *
 * The loop decides; this file connects it. Each round's change is made by one agent run in the try's own folder (a detached git
 * worktree), through the same run code as other goals. The measure runs in the same sandbox as the run's commands. The loop's
 * rounds and best version live in its state file; the goal record is what the page and a restart read. Stop aborts the loop's signal
 * and the measure or check process it started, by the id recorded when it started.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderSession } from '@/lib/agent/providers';
import { sessionChecker } from '@/lib/improve/checker';
import { freezeMeasure, proposeMeasureSpecs, type FrozenManifest } from '@/lib/improve/frozen';
import { gitFolderPorts, startPoint } from '@/lib/improve/gitPorts';
import { PersonNeeded, runImprove, type AgentContext, type LoopPorts } from '@/lib/improve/loop';
import { runMeasure, stopGroup, type MeasureRun } from '@/lib/improve/measure';
import { ownedElsewhere, loadState, recoverAfterRestart, saveState, stateRoot, TERMINAL, type LoopSettings, type LoopState, type LoopStatus, type RoundRecord } from '@/lib/improve/state';
import { wrapSandboxedCommand } from '../sandboxRuntime';
import { processAlive } from '../fileLock';
import { loadGoal, updateGoal, type GoalRecord, type GoalStatus } from '../goalStore';
import { isPermanentQuota } from '../goalJudge';
import { LONG_OUTAGE_MIN, LONG_OUTAGE_WAIT_MIN, OUTAGE_WAITS_MIN } from '../outageWaits';
import { commandBaseEnv } from '../terminalRunner';
import { abortableSleep } from '../codeAgentLoop';

const HOUR = 60 * 60_000;
/** Fewer runs a side than this can never prove a gain at the keep rule's level (alpha 0.0003): the smallest count is raised to it. */
export const MIN_RUNS_TO_PROVE_A_GAIN = 7;
const DEFAULT_MEASURE_TIMEOUT_MS = 10 * 60_000;
const CHECK_TIMEOUT_MS = 10 * 60_000;
const CHECK_OUTPUT_CAP = 64 * 1024;

/** One agent run in a try's folder. Resolves with the run's text, or with an error message when the run failed (an outage, not a result). */
export type RunTry = (input: {
  sessionId: string;
  folder: string;
  prompt: string;
  signal: AbortSignal;
  onText: (delta: string, newMessage: boolean) => void;
  /** The improve goal's session: the round's run is recorded as one of its rounds, not as a conversation. */
  improveGoal?: string;
  /** Told the round's run id as soon as it exists. */
  onRunId?: (runId: string) => void;
}) => Promise<string | null>;

export interface ImproveDriveInput {
  goal: GoalRecord;
  /** Makes one agent turn in a try's folder. See improveRun.ts for the real one. */
  runTry: RunTry;
  /** The model for the "only the number" checker. Null: the checker is not set up, and each kept round says so. */
  session: ProviderSession | null;
  /** The checker itself, when it is not the session's model (tests). Defaults to sessionChecker on `session`. */
  judge?: LoopPorts['judge'];
  signal?: AbortSignal;
  /** The wait unit of the outage waits in minutes (tests shorten it). Default: one minute. */
  waitUnitMs?: number;
  /** Told how many minutes each wait after an outage is. */
  onWait?: (minutes: number) => void;
  /** Where the try folders go. Outside the state folder (the sandbox denies writes there) and outside /var (the run's path guard blocks it). */
  folderBase?: string;
}

/** The loops running in this process, by loop id: the session's, and the controller that stops it. */
const activeLoops = new Map<string, { sessionId: string; controller: AbortController }>();

/**
 * The loop's id for a goal: a fixed, safe name made from the session and the goal's creation time, so each improve goal in a chat
 * has its own loop, state, folders and branches. A restart finds the same id, because the record keeps its creation time.
 */
export function improveId(goal: Pick<GoalRecord, 'sessionId' | 'createdAt'>): string {
  return `imp-${createHash('sha256').update(`${goal.sessionId}\n${goal.createdAt}`).digest('hex').slice(0, 24)}`;
}

/** Stops the improve loop of a session, also while it waits between tries after an outage. Returns false when none is running here. */
export function stopImprove(sessionId: string): boolean {
  let found = false;
  for (const entry of activeLoops.values()) {
    if (entry.sessionId !== sessionId) continue;
    entry.controller.abort();
    found = true;
  }
  return found;
}

/** Registers a loop as running in this process. A second one for the same loop id is refused. */
function registerLoop(sessionId: string, id: string, outer?: AbortSignal): AbortController {
  if (activeLoops.has(id)) throw new Error('This improve goal is already running.');
  const controller = new AbortController();
  activeLoops.set(id, { sessionId, controller });
  outer?.addEventListener('abort', () => controller.abort(), { once: true });
  return controller;
}

function unregisterLoop(id: string, controller: AbortController): void {
  if (activeLoops.get(id)?.controller === controller) activeLoops.delete(id);
}

/**
 * Marks an improve goal stopped by the person: its loop state and its goal record. Used when the loop is not running in this
 * process (a restart, or a wait between tries that Stop ended). A goal that has already ended is left as it is.
 */
export async function markImproveStopped(goal: GoalRecord): Promise<boolean> {
  const id = improveId(goal);
  const state = await loadState(id).catch(() => null);
  const current = (await loadGoal(goal.sessionId).catch(() => null)) ?? goal;
  const live = (state !== null && !TERMINAL.includes(state.status)) || ['active', 'waiting', 'asleep'].includes(current.status);
  if (!live) return false;
  const note = 'Stopped by the person. The best version is kept.';
  if (state && !TERMINAL.includes(state.status)) await saveState({ ...state, status: 'stopped', note, running: null, owner: null });
  await updateGoal(goal.sessionId, (record) => {
    record.status = 'stopped';
    record.note = note;
  }).catch(() => undefined);
  return true;
}

/** Maps the loop's status to the goal's status, in the words the page uses. */
export function goalStatusFor(status: LoopStatus): GoalStatus {
  switch (status) {
    case 'ready':
    case 'running':
      return 'active';
    case 'paused':
    case 'needs_you':
      return 'waiting';
    case 'stopped':
      return 'stopped';
    case 'met':
      return 'met';
    case 'out_of_time':
      return 'out_of_time';
    case 'stuck':
    case 'out_of_rounds':
      return 'stalled';
    default:
      return 'failed';
  }
}

/**
 * A run failure that only the person can fix, in words for them: no key, a model the provider does not have, or no credit. Null for
 * anything else, which is an outage that waiting can clear (or a fault the loop reports as it is).
 */
export function personNeededReason(message: string): string | null {
  if (/\(no API key found\)|no api key|api key (is )?(missing|not set)/i.test(message)) return 'There is no API key for the model, so the agent cannot run. Add a key in Settings.';
  if (/model[^.]*(not found|not entitled|does not exist)|model_not_entitled/i.test(message)) return 'The model was not found at its provider. Choose another model in the goal.';
  if (isPermanentQuota({ message })) return 'The provider account has no credit left or is over its limit. Add credit or raise the limit.';
  return null;
}

/** The loop's settings from the goal's measure. Unset values take the defaults the loop is tested with. */
export function settingsFor(goal: GoalRecord, id: string): LoopSettings {
  const improve = goal.improve;
  if (!improve) throw new Error('This goal is not an improve-by-number goal.');
  const runsPerMeasure = improve.runsPerMeasure ?? 5;
  return {
    id,
    projectRoot: goal.projectRoot,
    command: improve.command,
    rule: improve.rule,
    direction: improve.direction,
    ...(improve.target !== undefined ? { target: improve.target } : {}),
    ...(improve.checksCommand ? { checksCommand: improve.checksCommand } : {}),
    runsPerMeasure,
    maxRuns: Math.max(MIN_RUNS_TO_PROVE_A_GAIN, runsPerMeasure, improve.maxRuns ?? 10),
    noGainRounds: improve.noGainRounds ?? 8,
    ...(improve.maxRounds !== undefined ? { maxRounds: improve.maxRounds } : {}),
    timeLimitMs: Math.round((improve.maxHours ?? goal.maxMs / HOUR) * HOUR),
    measureTimeoutMs: improve.measureTimeoutMs ?? DEFAULT_MEASURE_TIMEOUT_MS,
    protectProject: true,
  };
}

/** Notes the goal carries about its settings, before anything else it says (for example a raised run count). */
export function settingsNotices(goal: GoalRecord): string[] {
  const maxRuns = goal.improve?.maxRuns;
  if (maxRuns === undefined || maxRuns >= MIN_RUNS_TO_PROVE_A_GAIN) return [];
  return [`The measure is set to at least ${MIN_RUNS_TO_PROVE_A_GAIN} runs a side: ${maxRuns} runs cannot prove a gain at the 0.0003 level, so the runs were raised to ${MIN_RUNS_TO_PROVE_A_GAIN}.`];
}

/** The prompt for one round. The best number, the last rounds, what was ruled out and the person's notes are all in it. */
export function improvePrompt(input: {
  round: number;
  settings: LoopSettings;
  bestMedian: number;
  lastRounds: RoundRecord[];
  ruledOut: Array<{ idea: string; reason: string }>;
  notes: string[];
  measureFiles: string[];
}): string {
  const { settings } = input;
  const unit = settings.direction === 'lower' ? 'Lower is better' : 'Higher is better';
  const lines = [
    `[improve round ${input.round}]`,
    'Make the project faster or better, so that its measure improves. Change the project\'s code only. Do not change the measure or these files, which are frozen: ' + (input.measureFiles.join(', ') || 'none') + '.',
    `The measure: ${settings.command}. ${unit}. The best number so far is ${input.bestMedian}.`,
    'Make one change, run the project\'s checks, and finish with one line that starts with "Change:" and says what you changed in the code and where, not how it went. If you change a file the request does not name, name it in leftAsIs with the reason when you finish.',
  ];
  if (input.lastRounds.length) {
    lines.push('Last rounds:');
    for (const round of input.lastRounds) lines.push(`- ${round.idea || 'an idea'}: ${round.status}. ${round.reason}`.slice(0, 300));
  }
  if (input.ruledOut.length) {
    lines.push('Ideas already tried and ruled out (do not try them again):');
    for (const item of input.ruledOut.slice(-20)) lines.push(`- ${item.idea}: ${item.reason}`.slice(0, 300));
  }
  if (input.notes.length) {
    lines.push('Notes from the person, to weigh with the rest:');
    for (const note of input.notes) lines.push(`- ${note}`.slice(0, 500));
  }
  return lines.join('\n');
}

const MAX_IDEA = 160;

/**
 * What a round changed, in the agent's words: its last "Change:" line, which the prompt asks for. A run that leaves it out gives the
 * first line of its last message, where a reply says what was done. The first message was used before: "I'll start by inspecting the
 * files", which told later rounds nothing about what had been tried (a real run, 2 Jan 2027). Cut at a word, and marked when cut.
 */
export function ideaFrom(messages: readonly string[]): string {
  const linesOf = (message: string) => message.split('\n').map((line) => line.replace(/^[\s>*#-]+/, '').replace(/[*\s]+$/, '')).filter((line) => line && !/^not verified\b/i.test(line));
  const spoken = messages.map(linesOf).filter((lines) => lines.length);
  const named = spoken.flat().map((line) => /^change\**:\**\s*(.+)$/i.exec(line)?.[1]).filter(Boolean).pop();
  const idea = named ?? spoken[spoken.length - 1]?.[0] ?? '';
  if (idea.length <= MAX_IDEA) return idea;
  return `${idea.slice(0, MAX_IDEA - 1).replace(/\s+\S*$/, '')}…`;
}

/** Runs the project's own checks in a folder, sandboxed like the measure. A failure to start is an outage, not a failure. */
function runChecks(command: string, cwd: string, signal: AbortSignal, onStart: (pid: number) => void): Promise<{ ok: boolean; detail: string; outage?: boolean }> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve({ ok: false, detail: 'Stopped before the checks ran.', outage: true });
    const launch = wrapSandboxedCommand('/bin/sh', ['-c', command], cwd, { protectProject: true });
    let child;
    try {
      child = spawn(launch.command, launch.args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: commandBaseEnv() });
    } catch (error) {
      return resolve({ ok: false, detail: `The checks could not start: ${(error as Error).message}`, outage: true });
    }
    if (child.pid !== undefined) onStart(child.pid);
    let output = '';
    let settled = false;
    const done = (result: { ok: boolean; detail: string; outage?: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => {
      if (child.pid !== undefined) stopGroup(child.pid);
    };
    const timer = setTimeout(() => {
      if (child.pid !== undefined) stopGroup(child.pid);
      done({ ok: false, detail: 'The checks took too long and were stopped.' });
    }, CHECK_TIMEOUT_MS);
    signal.addEventListener('abort', onAbort, { once: true });
    const collect = (chunk: Buffer) => {
      if (output.length < CHECK_OUTPUT_CAP) output += chunk.toString('utf8');
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    child.on('error', (error) => done({ ok: false, detail: `The checks failed to run: ${error.message}`, outage: true }));
    child.on('close', (code) => {
      if (signal.aborted) return done({ ok: false, detail: 'Stopped during the checks.', outage: true });
      if (code === 0) return done({ ok: true, detail: 'The checks pass.' });
      const tail = output.trim().split('\n').slice(-3).join(' | ').slice(0, 400);
      done({ ok: false, detail: `The checks exit with code ${code}${tail ? `: ${tail}` : '.'}` });
    });
  });
}

/**
 * Runs one improve loop for a goal until it ends, or pauses (an outage), or is stopped. Stop is a signal of `input.signal`. A loop left by a stopped server is picked
 * up here: its running try becomes "lost", its folder is removed, and a measure process it recorded is stopped by that id.
 * Returns the loop's final state. Every change is saved as it happens, and mirrored onto the goal record.
 */
export async function driveImprove(input: ImproveDriveInput): Promise<LoopState> {
  const { goal } = input;
  if (goal.goalKind !== 'improve' || !goal.improve) throw new Error('Not an improve-by-number goal.');
  const id = improveId(goal);
  const controller = registerLoop(goal.sessionId, id, input.signal);
  try {
    return await runLoopOnce(input, id, controller);
  } finally {
    unregisterLoop(id, controller);
  }
}

/**
 * Runs the loop again after each outage pause, waiting between tries as a goal does (goalDriver's waits). Stop ends the wait too.
 * Returns the state the loop ended in: a pause only when the wait is stopped by the person.
 */
export async function superviseImprove(input: ImproveDriveInput): Promise<LoopState> {
  const { goal } = input;
  if (goal.goalKind !== 'improve' || !goal.improve) throw new Error('Not an improve-by-number goal.');
  const id = improveId(goal);
  const controller = registerLoop(goal.sessionId, id, input.signal);
  const unit = input.waitUnitMs ?? 60_000;
  try {
    let rounds = (await loadState(id).catch(() => null))?.rounds.length ?? 0;
    // Minutes of waiting in this outage. A round finished since then starts a new outage, with short waits again.
    let waited = 0;
    for (let failures = 0; ; failures += 1) {
      const state = await runLoopOnce(input, id, controller);
      if (state.status !== 'paused' || controller.signal.aborted) return state;
      // A round was finished since the last outage: this is a new outage, so the waits start short again.
      if (state.rounds.length > rounds) {
        failures = 0;
        waited = 0;
      }
      rounds = state.rounds.length;
      // The same waits and words as a goal after an outage (goalDriver): short waits, then one long wait per hour after six hours.
      const longWait = waited >= LONG_OUTAGE_MIN;
      const minutes = longWait ? LONG_OUTAGE_WAIT_MIN : OUTAGE_WAITS_MIN[Math.min(failures, OUTAGE_WAITS_MIN.length - 1)]!;
      const cause = /^The model provider cannot answer \((.*)\)\. Nothing was kept\.$/.exec(state.note)?.[1];
      waited += minutes;
      const note = !cause
        ? `${state.note} Trying again in ${minutes} min.`
        : longWait
          ? `The model provider has not answered for ${Math.round((waited - minutes) / 60)} hours (${cause}). The work goes on by itself when it can. Nothing was kept.`
          : `The model provider cannot answer (${cause}). Trying again in ${minutes} min.`;
      const retryAt = Date.now() + minutes * unit;
      await updateGoal(goal.sessionId, (record) => {
        record.status = 'waiting';
        record.note = note;
        record.improveRetryAt = retryAt;
      }).catch(() => undefined);
      input.onWait?.(minutes);
      await abortableSleep(minutes * unit, controller.signal).catch(() => undefined);
      if (controller.signal.aborted) {
        await markImproveStopped(goal);
        return (await loadState(id)) ?? state;
      }
    }
  } finally {
    unregisterLoop(id, controller);
  }
}

async function runLoopOnce(input: ImproveDriveInput, id: string, controller: AbortController): Promise<LoopState> {
  const { goal } = input;
  if (goal.goalKind !== 'improve' || !goal.improve) throw new Error('Not an improve-by-number goal.');
  const settings = settingsFor(goal, id);
  const folderBase = input.folderBase ?? path.join(os.homedir(), '.cache', 'codoptic', 'improve-tries', id);
  const now = () => Date.now();
  const signal = controller.signal;

  // The measure's and the checks' process id, recorded in the state file while it runs, so a restart can stop it by that id.
  const live = { pid: undefined as number | undefined, state: null as LoopState | null };
  // Notes the goal carries before the loop's own note: settings, and the person's changes the run leaves out.
  let extraNotices: string[] = [];
  const persist = async (next: LoopState): Promise<void> => {
    if (next.running) next.running = { ...next.running, measurePid: live.pid };
    live.state = next;
    await saveState(next, now());
    await updateGoal(goal.sessionId, (record) => {
      record.status = goalStatusFor(next.status);
      record.note = [...settingsNotices(goal), ...extraNotices, next.note].filter(Boolean).join(' ');
      record.usedMs = next.usedMs;
      if (next.status !== 'paused') record.improveRetryAt = undefined;
    }).catch(() => undefined);
  };
  const recordPid = (pid: number) => {
    live.pid = pid;
    if (live.state?.running) void persist(live.state).catch(() => undefined);
  };

  try {
    // The project folder is gone: only the person can put it back, so the goal stops as "needs you" rather than fail.
    if (!(await fs.stat(settings.projectRoot).then(() => true, () => false))) {
      const note = 'The project folder is not there any more, so nothing can run. Put the folder back, then start the goal again.';
      const existing = await loadState(id).catch(() => null);
      if (existing && !TERMINAL.includes(existing.status)) {
        await saveState({ ...existing, status: 'needs_you', note, owner: null, updatedAt: now() }, now());
        await updateGoal(goal.sessionId, (record) => {
          record.status = 'waiting';
          record.note = note;
        }).catch(() => undefined);
        return { ...existing, status: 'needs_you', note, owner: null };
      }
      await updateGoal(goal.sessionId, (record) => {
        record.status = 'waiting';
        record.note = note;
      }).catch(() => undefined);
      return { version: 1, settings, status: 'needs_you', note, start: null, best: null, frozen: null, rounds: [], ruledOut: [], running: null, usedMs: 0, owner: null, createdAt: now(), updatedAt: now() };
    }
    // The run starts from the last commit. Unsaved changes are not in it, and the goal says how many files they are.
    const start = startPoint(settings.projectRoot);
    if (start.uncommitted > 0) {
      const n = start.uncommitted;
      extraNotices = [`${n} ${n === 1 ? 'file' : 'files'} with changes in your folder ${n === 1 ? 'is' : 'are'} not in this run: it starts from the last commit.`];
    }
    const folderRoot = path.join(folderBase, 'tries');
    const git = gitFolderPorts({ projectRoot: settings.projectRoot, folderRoot, now });
    const frozenFolder = path.join(stateRoot(), 'frozen', id);

    let state = await loadState(id);
    if (state) {
      if (ownedElsewhere(state)) throw new Error('This improve goal is already running in another window.');
      const measurePid = state.running?.measurePid;
      const recovered = recoverAfterRestart(state, now());
      state = recovered.state;
      if (measurePid !== undefined && processAlive(measurePid)) stopGroup(measurePid);
      if (recovered.lostDir) await git.removeFolder(recovered.lostDir).catch(() => undefined);
    } else {
      const specs = goal.improve.frozen ?? (await proposeMeasureSpecs(settings.command, settings.projectRoot));
      await fs.rm(frozenFolder, { recursive: true, force: true });
      const frozen: FrozenManifest = await freezeMeasure({ folder: frozenFolder, projectRoot: settings.projectRoot, command: settings.command, specs });
      state = { version: 1, settings, status: 'ready', note: '', start: null, best: null, frozen, rounds: [], ruledOut: [], running: null, usedMs: 0, owner: null, createdAt: now(), updatedAt: now() };
    }
    state = { ...state, owner: { pid: process.pid, at: now() } };
    await persist(state);

    const judgePort = input.judge ?? (input.session ? sessionChecker(input.session, settings.command, signal) : undefined);
    const ports: LoopPorts = {
      ...git,
      runChecks: async (folder) => {
        const result = await runChecks(settings.checksCommand ?? '', folder, signal, recordPid);
        live.pid = undefined;
        return result;
      },
      agent: async (folder: string, context: AgentContext) => {
        // A Stop that arrived before this round's turn: nothing is started; the loop sees the stop after the agent.
        if (signal.aborted) return { idea: '' };
        // The notes are kept on the goal until a turn has worked: an outage loses none of them.
        const notes = (await loadGoal(goal.sessionId).catch(() => null))?.improveNotes ?? [];
        const prompt = improvePrompt({
          round: context.round,
          settings,
          bestMedian: context.bestMedian,
          lastRounds: live.state?.rounds.slice(-5) ?? [],
          ruledOut: context.ruledOut,
          notes,
          measureFiles: (frozen(live.state) ?? []).map((entry) => (entry.spec.kind === 'file' ? entry.spec.rel : `${entry.spec.rel}:${entry.spec.key}`)),
        });
        const messages: string[] = [];
        let runId: string | undefined;
        const failure = await input.runTry({
          sessionId: `${goal.sessionId}-try-${context.round}`, folder, prompt, signal,
          improveGoal: goal.sessionId,
          onRunId: (id) => {
            runId = id;
          },
          onText: (delta, newMessage) => {
            if (newMessage || messages.length === 0) messages.push('');
            messages[messages.length - 1] += delta;
          },
        });
        if (failure) {
          const reason = personNeededReason(failure);
          throw reason ? new PersonNeeded(reason) : new Error(failure);
        }
        // The turn ended without an outage: the notes it was given are delivered. A note written meanwhile stays.
        if (notes.length) {
          await updateGoal(goal.sessionId, (record) => {
            const left = [...(record.improveNotes ?? [])];
            for (const delivered of notes) {
              const at = left.indexOf(delivered);
              if (at >= 0) left.splice(at, 1);
            }
            record.improveNotes = left;
          }).catch(() => undefined);
        }
        const idea = ideaFrom(messages);
        return { idea: idea || `round ${context.round}`, ...(runId ? { runId } : {}) };
      },
      measure: async (folder, options) => {
        const run: MeasureRun = await runMeasure({
          command: settings.command,
          cwd: folder,
          rule: settings.rule,
          timeoutMs: settings.measureTimeoutMs,
          signal: options.signal,
          sandbox: options.sandbox,
          env: commandBaseEnv(),
          onStart: (pid) => recordPid(pid),
        });
        live.pid = undefined;
        return run;
      },
      ...(judgePort ? { judge: judgePort } : {}),
      now,
    };

    // The loop saves its own final state (status, owner cleared) before it returns.
    const ended = await runImprove(state, ports, { signal, persist });
    // A loop that has ended never runs again: its folders (each with its own packages) go. Every kept change stays on its branch.
    if (TERMINAL.includes(ended.status)) {
      const names = [`${id}-best`, ...(ended.running ? [ended.running.dir] : [])];
      for (const name of names) await git.removeFolder(name).catch(() => undefined);
    }
    return ended;
  } catch (error) {
    await updateGoal(goal.sessionId, (record) => {
      record.status = 'failed';
      record.note = (error as Error).message;
    }).catch(() => undefined);
    throw error;
  }
}

/** The frozen entries of the loop's state, read for the prompt. */
function frozen(state: LoopState | null) {
  return state?.frozen?.entries ?? null;
}
