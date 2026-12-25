/**
 * One bench run of one task against a running Codoptic server: build the fixture, drive every turn in one session,
 * grade the end state. Shared by the outcome bench (run.ts) and the live probes (scripts/agent-probes).
 *
 * The counts come from the recorded frames through metrics.ts, the same reader the offline replay uses.
 */
import os from 'node:os';
import path from 'node:path';
import { resolveEvalCreds } from '../agent-eval/lib/env';
import { runAgent, type AgentRequestBody } from '../agent-eval/lib/sse';
import type { BenchRun, BenchTask, Grade } from './tasks';
import { shouldNudge } from './classify';
import { changedFiles, createTaskFixture } from './fixture';
import { INTERNAL_STEPS, summariseFrames, type Frame, type TimeSplit } from './metrics';
import type { ProviderFailureKind } from '../../lib/agent/providers/retry';

export const FIXTURE_BASE = path.join(os.homedir(), 'Downloads', 'codoptic-agent-bench');

export interface TaskResult {
  task: string;
  attempt: number;
  /** Which try at this attempt this is: 0 for the first, more after a provider outage. Set by run.ts. */
  retry?: number;
  grade: Grade;
  seconds: number;
  toolCalls: number;
  toolErrors: number;
  /** Failures the model could retry from. Not counted as tool errors. */
  recoverableErrors: number;
  editFailures: number;
  turns: number;
  tools: Record<string, number>;
  stop: string;
  /** The supervisor verdict the run ended with, when the server reported one. */
  verdict?: string;
  costUsd?: number;
  tokensIn?: number;
  tokensOut?: number;
  /** The model that answered each turn. */
  modelsByTurn?: string[];
  /** Set when the run ended on a provider outage. Such an attempt is reported apart and is not a pass or a fail. */
  outage?: ProviderFailureKind;
  /** Turns the provider failed on and the run recovered from. */
  outageRetries?: number;
  outageKinds?: ProviderFailureKind[];
  timeSplit?: TimeSplit | null;
  repeatedReads?: number;
  writeCalls?: number;
  answer: string;
}

export interface RunTaskOptions {
  /** Folder name under the fixture base, so two benches can run at once. */
  group?: string;
  /** Use this folder as the project instead of one named after the task. */
  root?: string;
  /** Called with the project folder after the fixture is built and before the first turn (extra setup, such as a sibling folder). */
  setup?: (root: string) => void;
  /** Every SSE event, with the client time in ms after its turn's request and the turn index. */
  onFrame?: (frame: Frame) => void;
  /** Grade the end state with this instead of the task's own grader. */
  grade?: (root: string, run: BenchRun) => Grade;
  /** Autonomy level for the run instead of BENCH_AUTONOMY (a probe on approvals uses `approval_required`). */
  autonomy?: string;
  /** The caller answers approval cards itself (through the approve and reject routes), so the run waits for it instead of failing. */
  answersApprovals?: boolean;
  /** The caller answers the diff gate itself (through the validate route). The harness then does not confirm the parked diff on its own. */
  ownsDiffGate?: boolean;
  /** Steps the model took, for a caller that wants them. */
  onTurnStart?: (turn: number, prompt: string) => void;
}

export async function runTask(task: BenchTask, attempt: number, baseUrl: string, creds: ReturnType<typeof resolveEvalCreds>, options: RunTaskOptions = {}): Promise<TaskResult> {
  // Repeats of one task run at the same time, so each attempt gets its own folder.
  const root = options.root ?? path.join(FIXTURE_BASE, options.group ?? '', attempt > 1 ? `${task.id}-${attempt}` : task.id);
  createTaskFixture(task, root);
  options.setup?.(root);
  // Every turn of one attempt shares a session and the conversation so far, as the app sends it.
  const sessionBase = `bench-${task.id}-${Date.now()}`;
  let sessionId = sessionBase;
  const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  const started = Date.now();
  const frames: Frame[] = [];
  const texts: string[] = [];
  let stop = '';
  let askedUser = false;
  let clientError: string | undefined;
  const trace = Boolean(process.env.BENCH_TRACE);
  const turnList: Array<{ mode: 'ask' | 'plan' | 'code'; prompt: string; newSession?: boolean }> = [
    { mode: task.mode, prompt: task.prompt },
    ...(task.followUps ?? []).map((followUp) => ({
      mode: followUp.mode,
      // A function prompt is built from the folder as the earlier turns left it.
      prompt: typeof followUp.prompt === 'function' ? followUp.prompt(root) : followUp.prompt,
      newSession: followUp.newSession,
    })),
  ];
  // A headless run has no one to answer a question, so a run that stops on one gets one nudge to proceed (G1 re-prompt).
  // The attempt still counts, and the question stays recorded in askedUser.
  let nudged = false;
  for (let index = 0; index < turnList.length; index += 1) {
    const turn = turnList[index]!;
    const askedAtStart = askedUser;
    // A new session has a new id and none of the earlier messages (cross-session probes).
    if (turn.newSession) {
      sessionId = `${sessionBase}-s${index}`;
      history.length = 0;
    }
    history.push({ role: 'user', content: turn.prompt });
    const body: AgentRequestBody = {
      sessionId,
      projectRoot: root,
      projectName: task.id,
      messages: [...history],
      model: creds.model,
      providerId: creds.providerId,
      apiKey: creds.apiKey,
      ...(creds.endpoint ? { endpoint: creds.endpoint } : {}),
      mode: turn.mode,
      toolBudget: 60,
      autonomy: options.autonomy ?? (process.env.BENCH_AUTONOMY || 'full_access_local'),
    };
    // Frame times count from this turn's request, not from the first turn, so a late turn is not measured against the first.
    const turnStarted = Date.now();
    options.onTurnStart?.(index, turn.prompt);
    let result: Awaited<ReturnType<typeof runAgent>>;
    try {
      result = await runAgent(body, {
        baseUrl,
        // The slowest baseline pass took 892 s; a slow correct run should not be recorded as a crash.
        timeoutMs: Number(process.env.BENCH_TIMEOUT_MS) || 1_800_000,
        // Nobody answers an approval card in a bench run: fail at once with the reason, not after the timeout.
        failOnApproval: !options.answersApprovals,
        confirmDiff: !options.ownsDiffGate,
        onEvent: (event) => {
          const frame: Frame = { t: Date.now() - turnStarted, turn: index, event };
          frames.push(frame);
          options.onFrame?.(frame);
          if (!trace) return;
          const elapsed = ((Date.now() - started) / 1000).toFixed(0).padStart(4);
          if (event.type === 'tool_start' && !isInternal(event.tool)) {
            console.log(`   ${elapsed}s ${String(event.tool)} ${JSON.stringify(event.input ?? {}).slice(0, 140)}`);
          } else if (event.type === 'tool_result' && !isInternal(event.tool)) {
            const failed = event.error || event.recoverable;
            console.log(`   ${elapsed}s   ${failed ? 'ERR' : '-> '} ${String(event.output ?? '').replace(/\s+/g, ' ').slice(0, 140)}`);
          }
        },
      });
    } catch (error) {
      // A timeout or a dropped stream ends this task, not the whole round: what is on disk is still graded (re-bench cmp1).
      // A request for approval is the harness set up wrongly, and still fails the call.
      if ((error as Error).name !== 'AbortError' && !(error instanceof TypeError)) throw error;
      clientError = `client error: ${(error as Error).message.slice(0, 120)}`;
      break;
    }
    const turnFrames = frames.filter((frame) => frame.turn === index);
    // This turn's stop, as the loop above has always read it: empty until the turn's own run event.
    stop = summariseFrames(turnFrames).stop;
    texts.push(result.text);
    history.push({ role: 'assistant', content: result.text.slice(-4_000) || '(no reply)' });
    askedUser = summariseFrames(frames).askedUser || askedUser;
    // A failed turn ends the session: a later turn cannot build on work that never finished. Grading decides.
    if (stop.startsWith('agent_error') || stop === 'run.failed' || stop === 'run.cancelled') break;
    if (shouldNudge({ expectsAsk: task.expectsAsk, askedUser, askedAtStart, alreadyNudged: nudged, isLastTurn: index === turnList.length - 1 })) {
      nudged = true;
      turnList.push({
        mode: task.mode,
        prompt: 'Nobody will answer questions in this run. Choose the most reasonable option from the task and carry on to the end. Do not ask again.',
      });
    }
  }
  const metrics = summariseFrames(frames);
  if (clientError) metrics.stop = clientError;
  const run: BenchRun = { text: texts.join('\n'), tools: metrics.tools, changedFiles: changedFiles(root), askedUser, verdict: metrics.verdict };
  let grade: Grade;
  try {
    grade = (options.grade ?? task.grade)(root, run);
  } catch (error) {
    grade = { ok: false, detail: `grader crashed: ${(error as Error).message.slice(0, 200)}` };
  }
  const spend = metrics.spend;
  return {
    task: task.id,
    attempt,
    grade,
    seconds: Math.round((Date.now() - started) / 1000),
    toolCalls: metrics.tools.length,
    toolErrors: metrics.toolErrors,
    recoverableErrors: metrics.recoverableErrors,
    editFailures: metrics.editFailures,
    turns: metrics.turns,
    tools: metrics.toolCounts,
    stop: metrics.stop,
    verdict: metrics.verdict,
    costUsd: typeof spend.costUsd === 'number' ? spend.costUsd : undefined,
    tokensIn: typeof spend.inputTokens === 'number' ? spend.inputTokens : undefined,
    tokensOut: typeof spend.outputTokens === 'number' ? spend.outputTokens : undefined,
    modelsByTurn: metrics.modelsByTurn,
    outage: metrics.outage,
    outageRetries: metrics.outageRetries,
    outageKinds: metrics.outageKinds,
    timeSplit: metrics.timeSplit,
    repeatedReads: metrics.repeatedReads,
    writeCalls: metrics.writeCalls,
    answer: (texts.at(-1) ?? '').slice(-600),
  };
}

function isInternal(tool: unknown): boolean {
  return INTERNAL_STEPS.has(String(tool));
}
