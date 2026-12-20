/**
 * Outcome benchmark for the Code Space agent.
 *
 *   npx tsx scripts/agent-bench/run.ts --selfcheck                 # prove every grader fails before / passes after
 *   npx tsx scripts/agent-bench/run.ts --base-url http://127.0.0.1:3200 [--task id[,id]] [--repeat N] [--label name]
 *
 * Needs a running Codoptic server and CODOPTIC_API_TOKEN (or the token file). Results are written as JSON
 * to scripts/agent-bench/results/<label>.json so runs can be compared over time.
 */
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEvalCreds } from '../agent-eval/lib/env';
import { TASKS, type BenchRun, type BenchTask } from './tasks';
import { changedFiles, createTaskFixture, writeFiles } from './fixture';
import { FIXTURE_BASE, runTask, type TaskResult } from './runTask';

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');
/** Runs with different labels get their own fixture folders, so two benches can run at once. */
let fixtureGroup = '';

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
        const res = await runTask(item.task, item.attempt, baseUrl, creds, { group: fixtureGroup });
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
