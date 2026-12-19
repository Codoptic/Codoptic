/**
 * Outcome benchmark for the Code Space agent.
 *
 *   npx tsx scripts/agent-bench/run.ts --selfcheck                 # prove every grader fails before / passes after
 *   npx tsx scripts/agent-bench/run.ts --base-url http://127.0.0.1:3200 [--task id[,id]] [--repeat N] [--label name]
 *
 * Needs a running Codoptic server and CODOPTIC_API_TOKEN (or the token file). Results are written as JSON
 * to scripts/agent-bench/results/<label>.json so runs can be compared over time.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEvalCreds } from '../agent-eval/lib/env';
import { runAgent, type AgentRequestBody } from '../agent-eval/lib/sse';
import { TASKS, type BenchRun, type BenchTask, type Grade } from './tasks';
import { isAskTool, isEditTool, shouldNudge, toolFailure } from './classify';

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');
const FIXTURE_BASE = path.join(os.homedir(), 'Downloads', 'codoptic-agent-bench');
/** Runs with different labels get their own fixture folders, so two benches can run at once. */
let fixtureGroup = '';
/** Steps the runtime emits as tool events before the model's first turn; not model tool calls. */
const INTERNAL_STEPS = new Set(['classify_task', 'load_project_rules', 'load_project_memories', 'context_graph', 'validation_strategy', 'knowledge_graph', 'build_context', 'plan_validation']);

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'bench', GIT_AUTHOR_EMAIL: 'bench@example.invalid', GIT_COMMITTER_NAME: 'bench', GIT_COMMITTER_EMAIL: 'bench@example.invalid' } });
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

export function createTaskFixture(task: BenchTask, root: string): void {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  writeFiles(root, task.files);
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'Initial commit']);
  for (const commit of task.history ?? []) {
    writeFiles(root, commit.files);
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', commit.message]);
  }
}

/** Files changed relative to the fixture's last commit, ignoring the agent's own bookkeeping. */
function changedFiles(root: string): string[] {
  return git(root, ['status', '--porcelain', '--untracked-files=all'])
    .split('\n')
    .map((line) => line.slice(3).trim())
    .filter((file) => file && !file.startsWith('.codoptic') && !/^(STATUS|DECISIONS|PLAN)\.md$/.test(file) && !file.includes('__pycache__'));
}

function selfcheck(): number {
  let failures = 0;
  for (const task of TASKS) {
    const root = path.join(FIXTURE_BASE, `selfcheck-${task.id}`);
    createTaskFixture(task, root);
    const emptyRun: BenchRun = { text: '', tools: [], changedFiles: [], askedUser: false };
    if (!task.solution) {
      console.log(`  skip  ${task.id} (graded on behaviour)`);
      rmSync(root, { recursive: true, force: true });
      continue;
    }
    const before = task.grade(root, emptyRun);
    writeFiles(root, task.solution);
    const after = task.grade(root, { ...emptyRun, text: task.referenceText ?? '', changedFiles: changedFiles(root) });
    const ok = !before.ok && after.ok;
    if (!ok) failures += 1;
    console.log(`  ${ok ? 'ok   ' : 'FAIL '} ${task.id}  before=${before.ok ? 'PASS(bad)' : 'fail'}  after=${after.ok ? 'pass' : `FAIL: ${after.detail}`}`);
    rmSync(root, { recursive: true, force: true });
  }
  return failures;
}

interface TaskResult {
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

async function runTask(task: BenchTask, attempt: number, baseUrl: string, creds: ReturnType<typeof resolveEvalCreds>): Promise<TaskResult> {
  // Repeats of one task run at the same time, so each attempt gets its own folder.
  const root = path.join(FIXTURE_BASE, fixtureGroup, attempt > 1 ? `${task.id}-${attempt}` : task.id);
  createTaskFixture(task, root);
  // Every turn of one attempt shares a session and the conversation so far, as the app sends it.
  const sessionId = `bench-${task.id}-${Date.now()}`;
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
  const turnList: Array<{ mode: 'ask' | 'plan' | 'code'; prompt: string }> = [
    { mode: task.mode, prompt: task.prompt },
    ...(task.followUps ?? []).map((followUp) => ({
      mode: followUp.mode,
      // A function prompt is built from the folder as the earlier turns left it.
      prompt: typeof followUp.prompt === 'function' ? followUp.prompt(root) : followUp.prompt,
    })),
  ];
  // A headless run has no one to answer a question, so a run that stops on one gets one nudge to proceed (G1 re-prompt).
  // The attempt still counts, and the question stays recorded in askedUser.
  let nudged = false;
  for (let index = 0; index < turnList.length; index += 1) {
    const turn = turnList[index]!;
    const askedAtStart = askedUser;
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
      autonomy: process.env.BENCH_AUTONOMY || 'full_access_local',
    };
    stop = '';
    const result = await runAgent(body, {
      baseUrl,
      // The slowest baseline pass took 892 s; a slow correct run should not be recorded as a crash.
      timeoutMs: Number(process.env.BENCH_TIMEOUT_MS) || 1_800_000,
      // Nobody answers an approval card in a bench run: fail at once with the reason, not after the timeout.
      failOnApproval: true,
      onEvent: (event) => {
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
    grade = task.grade(root, run);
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

async function main() {
  const argv = process.argv.slice(2);
  const flag = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes('--selfcheck')) {
    const failures = selfcheck();
    console.log(failures ? `\n${failures} grader(s) are broken.` : '\nAll graders fail on the fixture and pass on the reference solution.');
    process.exit(failures ? 1 : 0);
  }
  const baseUrl = flag('--base-url') ?? 'http://127.0.0.1:3200';
  const wanted = flag('--task')?.split(',');
  const repeat = Number(flag('--repeat') ?? '1');
  const label = flag('--label') ?? new Date().toISOString().replace(/[:.]/g, '-');
  fixtureGroup = label.replace(/[^A-Za-z0-9._-]+/g, '-');
  const creds = resolveEvalCreds(REPO_ROOT, flag('--provider') ?? 'freerouter');
  const tasks = wanted ? TASKS.filter((task) => wanted.includes(task.id)) : TASKS;
  const concurrency = Math.max(1, Number(flag('--concurrency') ?? '1'));
  console.log(`agent-bench: model=${creds.model} tasks=${tasks.length} repeat=${repeat} concurrency=${concurrency}`);

  const queue: Array<{ task: BenchTask; attempt: number }> = [];
  for (let attempt = 1; attempt <= repeat; attempt += 1) for (const task of tasks) queue.push({ task, attempt });
  const results: TaskResult[] = [];
  async function worker() {
    for (let item = queue.shift(); item; item = queue.shift()) {
      try {
        const res = await runTask(item.task, item.attempt, baseUrl, creds);
        results.push(res);
        console.log(`${res.grade.ok ? 'PASS' : 'FAIL'} ${res.task}#${res.attempt} ${res.seconds}s tools=${res.toolCalls} errs=${res.toolErrors} editErr=${res.editFailures} :: ${res.grade.detail}`);
      } catch (error) {
        results.push({ task: item.task.id, attempt: item.attempt, grade: { ok: false, detail: `run crashed: ${(error as Error).message}` }, seconds: 0, toolCalls: 0, toolErrors: 0, recoverableErrors: 0, editFailures: 0, turns: 0, tools: {}, stop: 'crash', answer: '' });
        console.log(`FAIL ${item.task.id}#${item.attempt} run crashed: ${(error as Error).message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));

  const passed = results.filter((r) => r.grade.ok).length;
  const outDir = path.join(REPO_ROOT, 'scripts', 'agent-bench', 'results');
  mkdirSync(outDir, { recursive: true });
  const summary = {
    label,
    model: creds.model,
    at: new Date().toISOString(),
    passRate: results.length ? passed / results.length : 0,
    passed,
    total: results.length,
    medianSeconds: median(results.map((r) => r.seconds)),
    meanToolCalls: mean(results.map((r) => r.toolCalls)),
    totalToolErrors: results.reduce((s, r) => s + r.toolErrors, 0),
    results,
  };
  writeFileSync(path.join(outDir, `${label}.json`), JSON.stringify(summary, null, 2));
  console.log(`\npass ${passed}/${results.length} (${Math.round(summary.passRate * 100)}%)  median ${summary.medianSeconds}s  mean tools ${summary.meanToolCalls.toFixed(1)}  tool errors ${summary.totalToolErrors}`);
  if (!existsSync(outDir)) mkdirSync(outDir);
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function mean(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
