/**
 * One bench run of one task against a running Codoptic server: build the fixture, drive every turn in one session,
 * grade the end state. Shared by the outcome bench (run.ts) and the live probes (scripts/agent-probes).
 */
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveEvalCreds } from '../agent-eval/lib/env';
import { runAgent, type AgentRequestBody } from '../agent-eval/lib/sse';
import type { BenchRun, BenchTask, Grade } from './tasks';
import { isAskTool, isEditTool, shouldNudge, toolFailure } from './classify';
import { changedFiles, createTaskFixture } from './fixture';

export const FIXTURE_BASE = path.join(os.homedir(), 'Downloads', 'codoptic-agent-bench');
/** Steps the runtime emits as tool events before the model's first turn; not model tool calls. */
const INTERNAL_STEPS = new Set(['classify_task', 'load_project_rules', 'load_project_memories', 'context_graph', 'validation_strategy', 'knowledge_graph', 'build_context', 'plan_validation']);

export interface TaskResult {
  task: string;
  attempt: number;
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
  answer: string;
}

export interface RunTaskOptions {
  /** Folder name under the fixture base, so two benches can run at once. */
  group?: string;
  /** Use this folder as the project instead of one named after the task. */
  root?: string;
  /** Called with the project folder after the fixture is built and before the first turn (extra setup, such as a sibling folder). */
  setup?: (root: string) => void;
  /** Every SSE event, with the client time in ms after the first request. */
  onFrame?: (frame: { t: number; event: { type: string; [key: string]: unknown } }) => void;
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
  const tools: string[] = [];
  const texts: string[] = [];
  let toolErrors = 0;
  let recoverableErrors = 0;
  let editFailures = 0;
  let turns = 0;
  let stop = '';
  let spend: Record<string, unknown> = {};
  let askedUser = false;
  let verdict: string | undefined;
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
    stop = '';
    // Frame times count from the request, not from the first turn, so a late turn is not measured against the first.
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
        options.onFrame?.({ t: Date.now() - turnStarted, event });
        const t = ((Date.now() - started) / 1000).toFixed(0).padStart(4);
        if (event.type === 'tool_start') {
          const name = String(event.tool);
          if (INTERNAL_STEPS.has(name)) return;
          tools.push(name);
          if (isAskTool(name)) askedUser = true;
          if (trace) console.log(`   ${t}s ${name} ${JSON.stringify(event.input ?? {}).slice(0, 140)}`);
        } else if (event.type === 'tool_result') {
          if (INTERNAL_STEPS.has(String(event.tool))) return;
          const failure = toolFailure(event as { error?: unknown; recoverable?: unknown });
          if (failure === 'hard') toolErrors += 1;
          if (failure === 'recoverable') recoverableErrors += 1;
          if (failure && isEditTool(String(event.tool))) editFailures += 1;
          const failed = failure !== null;
          if (trace) console.log(`   ${t}s   ${failed ? 'ERR' : '-> '} ${String(event.output ?? '').replace(/\s+/g, ' ').slice(0, 140)}`);
        } else if (event.type === 'structured_event') {
          const inner = event.event as { type?: string; payload?: Record<string, unknown> } | undefined;
          if (inner?.type === 'spend.updated' && inner.payload) spend = inner.payload;
          if (inner?.type === 'model.turn' || inner?.type === 'model.request') turns += 1;
          if (inner?.type && /clarif|question|awaiting_user/.test(inner.type)) askedUser = true;
          if (inner?.type === 'run.completed' || inner?.type === 'run.failed' || inner?.type === 'run.cancelled') stop = inner.type;
          if (inner?.type === 'supervisor.verdict') {
            const status = inner.payload?.status ?? (inner as { status?: unknown }).status;
            if (typeof status === 'string') verdict = status;
          }
        } else if (event.type === 'agent_error') {
          stop = `agent_error: ${String(event.message).slice(0, 120)}`;
        }
      },
      });
    } catch (error) {
      // A timeout or a dropped stream ends this task, not the whole round: what is on disk is still graded (re-bench cmp1).
      // A request for approval is the harness set up wrongly, and still fails the call.
      if ((error as Error).name !== 'AbortError' && !(error instanceof TypeError)) throw error;
      stop = `client error: ${(error as Error).message.slice(0, 120)}`;
      break;
    }
    if (/awaiting|clarif/i.test(JSON.stringify(result.structured.slice(-5)))) askedUser = true;
    texts.push(result.text);
    history.push({ role: 'assistant', content: result.text.slice(-4_000) || '(no reply)' });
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
  const run: BenchRun = { text: texts.join('\n'), tools, changedFiles: changedFiles(root), askedUser, verdict };
  let grade: Grade;
  try {
    grade = (options.grade ?? task.grade)(root, run);
  } catch (error) {
    grade = { ok: false, detail: `grader crashed: ${(error as Error).message.slice(0, 200)}` };
  }
  const toolCounts: Record<string, number> = {};
  for (const name of tools) toolCounts[name] = (toolCounts[name] ?? 0) + 1;
  return {
    task: task.id,
    attempt,
    grade,
    seconds: Math.round((Date.now() - started) / 1000),
    toolCalls: tools.length,
    toolErrors,
    recoverableErrors,
    editFailures,
    turns,
    tools: toolCounts,
    stop,
    verdict,
    costUsd: typeof spend.costUsd === 'number' ? spend.costUsd : undefined,
    tokensIn: typeof spend.inputTokens === 'number' ? spend.inputTokens : undefined,
    tokensOut: typeof spend.outputTokens === 'number' ? spend.outputTokens : undefined,
    answer: (texts.at(-1) ?? '').slice(-600),
  };
}
