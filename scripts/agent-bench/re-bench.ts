/**
 * Reverse-engineer-then-rebuild bench on real local projects, run the same way for Codoptic and for another agent.
 *
 * Phase A (reverse-engineer): the agent reads a whole project and writes SPEC.md, a behavioural specification of the
 *   system and of one target module, detailed enough to rebuild it. A blind judge scores specs against the source.
 * Phase B (rebuild): a copy of the project with the target module and its tests deleted, plus the agent's own SPEC.md
 *   with long code blocks removed (so it cannot paste the original back). The agent rebuilds the module. The
 *   project's own tests, restored afterwards, grade it: the score is tests passed out of tests run.
 *
 *   npx tsx scripts/agent-bench/re-bench.ts run --base-url http://127.0.0.1:3202 [--task id[,id]] [--label name]
 *   npx tsx scripts/agent-bench/re-bench.ts prepare-a <task> <dir>          # fixture for another agent's phase A
 *   npx tsx scripts/agent-bench/re-bench.ts prepare-b <task> <spec> <dir>   # fixture for another agent's phase B
 *   npx tsx scripts/agent-bench/re-bench.ts grade-b <task> <dir>            # hidden tests on a rebuilt folder
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveEvalCreds } from '../agent-eval/lib/env';
import { git } from './fixture';
import { runTask, type TaskResult } from './runTask';
import type { BenchTask, Grade } from './tasks';

const HOME = os.homedir();
const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const RE_BASE = path.join(HOME, 'Downloads', 'codoptic-agent-bench', 're');

export interface ReTask {
  id: string;
  /** The real project, read only: fixtures are copies of its tracked files. */
  project: string;
  /** What to specify and then rebuild (deleted in phase B): files, or folders written with a trailing slash. */
  modules: string[];
  /** The rebuild target in words, for the prompts: defaults to the single module's path. */
  scope?: string;
  /** The project's own tests for that module: withheld in phase B, then restored to grade. */
  tests: string[];
  testCommand: [string, string[]];
  /** Tests the untouched project passes in a fixture, when that is fewer than all: the ceiling a rebuild is read against. */
  baseline?: number;
}

const WRITER_SYSTEM_TESTS = [
  'test/agent.test.js', 'test/api.test.js', 'test/diagram.test.js', 'test/exams.test.js', 'test/frontend-smoke.test.js',
  'test/guard.test.js', 'test/images.test.js', 'test/nimClient.test.js', 'test/pdf.test.js', 'test/questions.test.js',
  'test/services.test.js', 'test/store.test.js', 'test/theme-claim.test.js', 'test/tts.test.js',
];

export const RE_TASKS: ReTask[] = [
  {
    id: 'dls-optimize',
    project: path.join(HOME, 'Downloads/projects/dls'),
    modules: ['src/lib/chat/optimize.ts'],
    tests: ['tests/optimize.test.ts'],
    testCommand: ['node', ['--require', './tests/setup.cjs', '--import', 'tsx', '--test', 'tests/optimize.test.ts']],
  },
  {
    id: 'writer-score',
    project: path.join(HOME, 'Downloads/projects/writer'),
    modules: ['services/score.js'],
    tests: ['test/exams.test.js'],
    testCommand: ['node', ['--test', 'test/exams.test.js']],
  },
  {
    id: 'writer-guard',
    project: path.join(HOME, 'Downloads/projects/writer'),
    modules: ['services/guard.js'],
    tests: ['test/guard.test.js'],
    testCommand: ['node', ['--test', 'test/guard.test.js']],
  },
  {
    id: 'fretboard-guards',
    project: path.join(HOME, 'Downloads/projects/fretboard'),
    modules: ['lib/agent/guards.ts'],
    tests: ['tests/guards.test.ts', 'tests/gate.test.ts', 'tests/bowed-fingers.test.ts'],
    testCommand: ['npx', ['vitest', 'run', 'tests/guards.test.ts', 'tests/gate.test.ts', 'tests/bowed-fingers.test.ts']],
  },
  // The whole backend from a whole-system spec: 6,371 lines in index.js and 18 service modules, graded by the project's
  // 199 tests. client/ stays (the frontend smoke test reads it), and so do the eval and script callers. The untouched
  // project passes 198 in a fixture: the streamed-marking error test needs model keys from .env, which is never copied.
  {
    id: 'writer-system',
    project: path.join(HOME, 'Downloads/projects/writer'),
    modules: ['index.js', 'services/'],
    scope: 'the backend: index.js and every module under services/',
    tests: WRITER_SYSTEM_TESTS,
    // The hidden test files by name: a bare `node --test` would also run the agent's own tests and count them.
    testCommand: ['node', ['--test', ...WRITER_SYSTEM_TESTS]],
    baseline: 198,
  },
];

/** The rebuild target in words. */
function scopeOf(task: ReTask): string {
  return task.scope ?? (task.modules.length === 1 ? `the module ${task.modules[0]}` : `the modules ${task.modules.join(', ')}`);
}

const capitalised = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}`;

/** Runtime events worth a line in the trace: each one can explain time spent between tool calls. */
const TRACED_EVENTS = /^(?:turn\.|model\.|context\.compacted|completion\.sent_back|file\.long_write|review\.|validation\.|repair\.|supervisor\.|run\.(?:completed|failed|cancelled))/;

/** Never copied into a fixture, tracked or not. */
const SECRET_FILE = /(^|\/)(\.env(\..*)?|.*\.pem|.*\.key|id_rsa.*)$/i;

/**
 * Every tool call with its input, and the head of its result, one JSON line each: what the agent read decides what its spec gets right.
 * Status lines and the runtime's own events (a turn asked again, compaction, review, validation) go in too, so a long gap between two
 * tool calls can be explained afterwards.
 */
function tracer(label: string, task: string, phase: 'A' | 'B'): (frame: { t: number; event: { type: string; [key: string]: unknown } }) => void {
  const file = path.join(import.meta.dirname, 'results', `re-${label}-${task}-${phase}.trace.jsonl`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '');
  // What the model said between tool calls, one line per message: without it a run that waits or gives up cannot be explained.
  let said = '';
  let saidAt = 0;
  const flush = () => {
    if (said.trim()) appendFileSync(file, `${JSON.stringify({ t: saidAt, said: said.trim().slice(0, 600) })}\n`);
    said = '';
  };
  return ({ t, event }) => {
    if (event.type === 'text_delta') {
      if (event.newMessage) flush();
      if (!said) saidAt = t;
      if (said.length < 600) said += String(event.delta ?? '');
      return;
    }
    if (event.type === 'tool_start') flush();
    if (event.type === 'tool_start') appendFileSync(file, `${JSON.stringify({ t, tool: event.tool, input: event.input })}\n`);
    else if (event.type === 'tool_result') appendFileSync(file, `${JSON.stringify({ t, tool: event.tool, error: Boolean(event.error), output: String(event.output ?? '').slice(0, 400) })}\n`);
    else if (event.type === 'agent_error') appendFileSync(file, `${JSON.stringify({ t, status: `error: ${String(event.message ?? '').slice(0, 300)}` })}\n`);
    else if (event.type === 'agent_status') {
      // Tool-draft and per-delta lines repeat many times a turn; the turn itself is in model.turn.
      const status = event.status as { title?: string; status?: string; id?: string } | undefined;
      if (status?.title && !/:tool-draft:|:model:text/.test(status.id ?? '')) appendFileSync(file, `${JSON.stringify({ t, status: `${status.status ?? ''} ${status.title}`.trim().slice(0, 300) })}\n`);
    }
    else if (event.type === 'structured_event') {
      const inner = event.event as { type?: string; payload?: Record<string, unknown> } | undefined;
      if (inner?.type && TRACED_EVENTS.test(inner.type)) appendFileSync(file, `${JSON.stringify({ t, event: inner.type, payload: JSON.stringify(inner.payload ?? {}).slice(0, 300) })}\n`);
    }
  };
}

function trackedFiles(project: string): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: project, encoding: 'utf8' })
    .split('\0')
    .filter((f) => f && !SECRET_FILE.test(f) && existsSync(path.join(project, f)));
}

/** Copy the project's tracked files (and a clone of node_modules, for its test runner) into `dir` as a fresh repo. */
export function copyProject(task: ReTask, dir: string, omit: string[] = []): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const skip = new Set(omit);
  const skipDirs = omit.filter((entry) => entry.endsWith('/'));
  for (const rel of trackedFiles(task.project)) {
    if (skip.has(rel) || skipDirs.some((dir) => rel.startsWith(dir))) continue;
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    execFileSync('cp', ['-c', path.join(task.project, rel), path.join(dir, rel)]);
  }
  // Installed packages of the root and of any package folder (writer's client/ has its own: the PDF tests load its
  // jsPDF and fonts), so the project's tests run in the fixture as they do in the original.
  const packageDirs = ['', ...new Set(trackedFiles(task.project).filter((rel) => rel.endsWith('/package.json')).map((rel) => path.dirname(rel)))];
  for (const rel of packageDirs) {
    const modules = path.join(task.project, rel, 'node_modules');
    if (existsSync(modules)) execFileSync('cp', ['-cR', modules, path.join(dir, rel, 'node_modules')]);
  }
  const ignore = path.join(dir, '.gitignore');
  const current = existsSync(ignore) ? readFileSync(ignore, 'utf8') : '';
  if (!/^\/?node_modules\/?$/m.test(current)) writeFileSync(ignore, `${current.trimEnd()}\nnode_modules/\n`);
  if (!existsSync(path.join(dir, '.git'))) git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '--allow-empty', '-m', 'Project snapshot']);
}

/**
 * The spec as phase B sees it: fenced code blocks longer than 12 lines are replaced by a note.
 *
 * Fences are found line by line, as Markdown does: a fence opens on a line that starts (after indentation) with three
 * or more backticks and carries no other backtick, and closes on a line of only backticks at least as long. A regex
 * over the whole text took inline backticks in prose (`reply.replace(/```[\s\S]*?```/g, ' ')`) for fences, paired
 * every later fence with the wrong partner, and deleted the prose between code blocks instead of the code (round 4:
 * the whole contradictions() algorithm was cut from the writer-guard spec).
 */
export function sanitizeSpec(spec: string): { text: string; removedBlocks: number } {
  const lines = spec.split('\n');
  const out: string[] = [];
  let removedBlocks = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const open = /^(\s*)(`{3,})[^`]*$/.exec(lines[i]!);
    if (!open) {
      out.push(lines[i]!);
      continue;
    }
    const fence = open[2]!;
    let close = -1;
    for (let j = i + 1; j < lines.length; j += 1) {
      const m = /^\s*(`{3,})\s*$/.exec(lines[j]!);
      if (m && m[1]!.length >= fence.length) {
        close = j;
        break;
      }
    }
    if (close < 0) {
      out.push(...lines.slice(i));
      break;
    }
    const bodyLines = close - i - 1;
    if (bodyLines > 12) {
      removedBlocks += 1;
      out.push(`${open[1]}(code block removed by the bench: describe behaviour, do not copy code)`);
    } else {
      out.push(...lines.slice(i, close + 1));
    }
    i = close;
  }
  return { text: out.join('\n'), removedBlocks };
}

export function prepareB(task: ReTask, spec: string, dir: string): { removedBlocks: number } {
  copyProject(task, dir, [...task.modules, ...task.tests]);
  const { text, removedBlocks } = sanitizeSpec(spec);
  writeFileSync(path.join(dir, 'SPEC.md'), text);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Add specification from analysis']);
  return { removedBlocks };
}

export interface RebuildScore {
  passed: number;
  failed: number;
  total: number;
  score: number;
  detail: string;
}

/** Restore the project's own tests into the rebuilt folder, run them, remove them again. */
export function gradeB(task: ReTask, dir: string): RebuildScore {
  // An agent's own test may share a hidden test's name (test/services.test.js): it is set aside while grading and put back after.
  const setAside: string[] = [];
  for (const rel of task.tests) {
    const target = path.join(dir, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    if (existsSync(target)) {
      renameSync(target, `${target}.agent`);
      setAside.push(target);
    }
    writeFileSync(target, readFileSync(path.join(task.project, rel)));
  }
  try {
    const [cmd, baseArgs] = task.testCommand;
    // One test that never settles (an open socket, a timer the rebuilt code does not unref) must fail on its own, not
    // void the run: sys3b's rebuild hit the 180 s kill mid-run and printed no summary to grade.
    const at = baseArgs.indexOf('--test');
    const args = at < 0 ? baseArgs : [...baseArgs.slice(0, at + 1), '--test-timeout=20000', '--test-force-exit', ...baseArgs.slice(at + 1)];
    const res = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', timeout: 180_000, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, NODE_ENV: 'test' } });
    const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;
    // node:test prints "ℹ pass N"; vitest prints one "Tests  F failed | P passed (T)" line.
    const vitest = /^\s*Tests\s+(.+?)\(\d+\)/m.exec(out.replace(/\u001b\[[0-9;]*m/g, ''))?.[1];
    const passed = Number((vitest ? /(\d+) passed/.exec(vitest)?.[1] : /ℹ pass (\d+)/.exec(out)?.[1]) ?? 0);
    const failed = Number((vitest ? /(\d+) failed/.exec(vitest)?.[1] : /ℹ fail (\d+)/.exec(out)?.[1]) ?? 0);
    const total = passed + failed;
    const failing = Array.from(out.matchAll(/^not ok \d+ - (.+)$/gm)).map((m) => m[1]).slice(0, 8);
    const crash = total === 0 ? out.trim().split('\n').slice(-4).join(' | ').slice(0, 300) : '';
    return {
      passed,
      failed,
      total,
      score: total ? passed / total : 0,
      detail: total ? `${passed}/${total} hidden tests pass${failing.length ? `; failing: ${failing.join('; ')}` : ''}` : `tests did not run: ${crash}`,
    };
  } finally {
    for (const rel of task.tests) rmSync(path.join(dir, rel), { force: true });
    for (const target of setAside) renameSync(`${target}.agent`, target);
  }
}

export function promptA(task: ReTask): string {
  return [
    'Reverse-engineer this project.',
    'Write SPEC.md at the project root. It must cover:',
    '1. The system: what the product does, its modules and their responsibilities, how data flows between them, external services and configuration.',
    `2. ${capitalised(scopeOf(task))}, precisely enough that an engineer who has never seen it could rebuild it and pass its tests: for every module, every export with its signature and types, inputs, outputs, rules and formulas, constants and tables, ordering and tie-breaks, error handling and edge cases, HTTP routes with their request and response shapes, and how each caller uses it.`,
    'Describe behaviour in prose, tables and short examples. Do not paste source code. Check every claim against the code before you write it.',
  ].join('\n');
}

export function promptB(task: ReTask): string {
  return [
    `${capitalised(scopeOf(task))} has been deleted from this project, along with its tests.`,
    'SPEC.md is a specification written from the original project. Rebuild what was deleted so the rest of the project works as before and its original tests would pass.',
    'Read SPEC.md and the code that uses what was deleted. Write your own tests for the behaviour SPEC.md describes and run them before you finish.',
  ].join('\n');
}

function asBenchTask(task: ReTask, phase: 'A' | 'B', grade: BenchTask['grade']): BenchTask {
  return { id: `${task.id}-${phase}`, summary: `${task.id} phase ${phase}`, mode: 'code', prompt: phase === 'A' ? promptA(task) : promptB(task), files: { '.bench': '' }, grade };
}

export interface ReResult {
  task: string;
  a: { seconds: number; toolCalls: number; toolErrors: number; specChars: number; stop: string; grade: Grade };
  b?: { seconds: number; toolCalls: number; toolErrors: number; stop: string; removedBlocks: number; score: RebuildScore };
}

/** `specFrom`: reuse the SPEC.md an earlier run (by label) wrote, and run phase B only. */
async function runCodoptic(tasks: ReTask[], baseUrl: string, label: string, specFrom?: string): Promise<ReResult[]> {
  // RE_BENCH_PROVIDER=nvidia calls NVIDIA directly, to tell the gateway's share of a run's time from the model's.
  const creds = resolveEvalCreds(REPO_ROOT, process.env.RE_BENCH_PROVIDER || 'freerouter');
  if (process.env.FREE_ROUTER_MODEL && creds.providerId === 'freerouter') creds.model = process.env.FREE_ROUTER_MODEL;
  const results: ReResult[] = [];
  await Promise.all(
    tasks.map(async (task) => {
      const dirA = path.join(RE_BASE, label, 'codoptic', task.id, 'A');
      const dirB = path.join(RE_BASE, label, 'codoptic', task.id, 'B');
      const specGrade = (root: string): Grade => {
        const spec = existsSync(path.join(root, 'SPEC.md')) ? readFileSync(path.join(root, 'SPEC.md'), 'utf8') : '';
        return { ok: spec.length > 2_000, detail: `SPEC.md ${spec.length} chars` };
      };
      const specDir = specFrom ? path.join(RE_BASE, specFrom, 'codoptic', task.id, 'A') : dirA;
      const a: TaskResult | null = specFrom
        ? null
        : await runTask(asBenchTask(task, 'A', specGrade), 1, baseUrl, creds, { root: dirA, setup: (root) => copyProject(task, root), onFrame: tracer(label, task.id, 'A') });
      const spec = existsSync(path.join(specDir, 'SPEC.md')) ? readFileSync(path.join(specDir, 'SPEC.md'), 'utf8') : '';
      const result: ReResult = {
        task: task.id,
        a: a
          ? { seconds: a.seconds, toolCalls: a.toolCalls, toolErrors: a.toolErrors, specChars: spec.length, stop: a.stop, grade: a.grade }
          : { seconds: 0, toolCalls: 0, toolErrors: 0, specChars: spec.length, stop: `reused from ${specFrom}`, grade: specGrade(specDir) },
      };
      console.log(a ? `[A] ${task.id}: ${a.grade.detail}, ${a.seconds}s, ${a.toolCalls} tools, stop=${a.stop}` : `[A] ${task.id}: SPEC.md ${spec.length} chars reused from ${specFrom}`);
      if (spec) {
        let removedBlocks = 0;
        let score: RebuildScore | undefined;
        const b = await runTask(asBenchTask(task, 'B', () => ({ ok: true, detail: 'graded below' })), 1, baseUrl, creds, {
          root: dirB,
          onFrame: tracer(label, task.id, 'B'),
          setup: (root) => ({ removedBlocks } = prepareB(task, spec, root)),
          grade: (root) => {
            score = gradeB(task, root);
            return { ok: score.score === 1, detail: score.detail };
          },
        });
        result.b = { seconds: b.seconds, toolCalls: b.toolCalls, toolErrors: b.toolErrors, stop: b.stop, removedBlocks, score: score! };
        console.log(`[B] ${task.id}: ${score?.detail}, ${b.seconds}s, ${b.toolCalls} tools, stop=${b.stop}`);
      }
      results.push(result);
    }),
  );
  return results;
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name: string) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const byId = (id: string) => {
    const task = RE_TASKS.find((t) => t.id === id);
    if (!task) throw new Error(`Unknown task ${id}. Known: ${RE_TASKS.map((t) => t.id).join(', ')}`);
    return task;
  };
  if (command === 'prepare-a') {
    copyProject(byId(rest[0]!), path.resolve(rest[1]!));
    console.log(`phase A fixture ready at ${path.resolve(rest[1]!)}`);
  } else if (command === 'prepare-b') {
    const { removedBlocks } = prepareB(byId(rest[0]!), readFileSync(rest[1]!, 'utf8'), path.resolve(rest[2]!));
    console.log(`phase B fixture ready at ${path.resolve(rest[2]!)} (${removedBlocks} long code blocks removed from the spec)`);
  } else if (command === 'grade-b') {
    console.log(JSON.stringify(gradeB(byId(rest[0]!), path.resolve(rest[1]!)), null, 2));
  } else if (command === 'run') {
    // The whole-system task runs only when asked for: it is hours, not minutes.
    const ids = flag('--task')?.split(',') ?? RE_TASKS.filter((t) => t.modules.every((m) => !m.endsWith('/'))).map((t) => t.id);
    const label = (flag('--label') ?? new Date().toISOString().replace(/[:.]/g, '-')).replace(/[^A-Za-z0-9._-]+/g, '-');
    const results = await runCodoptic(ids.map(byId), flag('--base-url') ?? 'http://127.0.0.1:3202', label, flag('--spec-from'));
    const outDir = path.join(REPO_ROOT, 'scripts', 'agent-bench', 'results');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, `re-${label}.json`), JSON.stringify({ label, model: process.env.FREE_ROUTER_MODEL, results }, null, 2));
    console.log(`wrote results/re-${label}.json`);
  } else {
    console.log('usage: re-bench.ts run|prepare-a|prepare-b|grade-b ...');
    process.exitCode = 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) void main();
