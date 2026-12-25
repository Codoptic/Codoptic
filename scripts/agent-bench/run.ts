/**
 * Outcome benchmark for the Code Space agent.
 *
 *   npx tsx scripts/agent-bench/run.ts --selfcheck                 # prove every grader fails before / passes after
 *   npx tsx scripts/agent-bench/run.ts --base-url http://127.0.0.1:3200 [--task id[,id]] [--repeat N] [--label name]
 *       [--record] [--outage-retries 2] [--outage-wait-ms 30000] [--outage-stop 3]
 *   npx tsx scripts/agent-bench/run.ts --replay <folder>            # offline: re-read recorded frames, no server or model
 *
 * Needs a running Codoptic server and CODOPTIC_API_TOKEN (or the token file). Results are written as JSON to
 * scripts/agent-bench/results/<label>.json, so runs can be compared over time (report.ts writes the table).
 * --record keeps each attempt's frames under results/frames/<label>/ so the run can be replayed offline.
 */
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEvalCreds } from '../agent-eval/lib/env';
import { TASKS, type BenchRun, type BenchTask } from './tasks';
import { changedFiles, createTaskFixture, writeFiles } from './fixture';
import { FIXTURE_BASE, runTask, type TaskResult } from './runTask';
import type { Frame } from './metrics';
import { buildSummary } from './summary';
import { runQueue } from './attempts';
import { replayDir, writeAttemptFrames } from './replay';

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');
const RESULTS_DIR = path.join(REPO_ROOT, 'scripts', 'agent-bench', 'results');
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

/** Replays a folder of recordings with no server, writes the summary, and exits 1 when a counted field no longer matches. */
function replay(dir: string, label: string): number {
  const { results, mismatches } = replayDir(dir);
  const model = results.find((result) => result.modelsByTurn?.length)?.modelsByTurn?.[0] ?? 'unknown';
  const summary = buildSummary(label, model, results, { mode: 'replay' });
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(path.join(RESULTS_DIR, `${label}.json`), JSON.stringify(summary, null, 2));
  for (const item of mismatches) console.log(`MISMATCH ${path.basename(item.file)}: ${item.fields.join(', ')}`);
  console.log(`replayed ${results.length} attempts from ${dir}: ${mismatches.length ? `${mismatches.length} differ from the live run` : 'every counted field matches the live run'}`);
  return mismatches.length ? 1 : 0;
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
  if (flag('--replay')) {
    const dir = path.resolve(flag('--replay')!);
    process.exit(replay(dir, flag('--label') ?? `${path.basename(dir)}-replay`));
  }
  const baseUrl = flag('--base-url') ?? 'http://127.0.0.1:3200';
  const wanted = flag('--task')?.split(',');
  const repeat = Number(flag('--repeat') ?? '1');
  const label = flag('--label') ?? new Date().toISOString().replace(/[:.]/g, '-');
  const record = argv.includes('--record');
  const outageRetries = Number(flag('--outage-retries') ?? '2');
  const outageWaitMs = Number(flag('--outage-wait-ms') ?? '30000');
  const outageStop = Number(flag('--outage-stop') ?? '3');
  fixtureGroup = label.replace(/[^A-Za-z0-9._-]+/g, '-');
  const creds = resolveEvalCreds(REPO_ROOT, flag('--provider') ?? 'freerouter');
  const tasks = wanted ? TASKS.filter((task) => wanted.includes(task.id)) : TASKS;
  const concurrency = Math.max(1, Number(flag('--concurrency') ?? '1'));
  const framesDir = path.join(RESULTS_DIR, 'frames', fixtureGroup);
  console.log(`agent-bench: model=${creds.model} tasks=${tasks.length} repeat=${repeat} concurrency=${concurrency}`);

  const queue: Array<{ task: BenchTask; attempt: number }> = [];
  for (let attempt = 1; attempt <= repeat; attempt += 1) for (const task of tasks) queue.push({ task, attempt });
  const { results, stoppedEarly, notRun } = await runQueue(
    queue,
    concurrency,
    async (item, retry) => {
      const frames: Frame[] = [];
      let res: TaskResult;
      try {
        res = await runTask(item.task, item.attempt, baseUrl, creds, { group: fixtureGroup, onFrame: (frame) => frames.push(frame) });
      } catch (error) {
        res = { task: item.task.id, attempt: item.attempt, grade: { ok: false, detail: `run crashed: ${(error as Error).message}` }, seconds: 0, toolCalls: 0, toolErrors: 0, recoverableErrors: 0, editFailures: 0, turns: 0, tools: {}, stop: 'crash', answer: '' };
        console.log(`FAIL ${item.task.id}#${item.attempt} run crashed: ${(error as Error).message}`);
      }
      res.retry = retry;
      if (record && res.stop !== 'crash') writeAttemptFrames(framesDir, res, frames);
      if (res.outage) console.log(`OUTAGE ${res.task}#${res.attempt} (${res.outage}), not counted as a fail; try ${retry + 1} of ${outageRetries + 1}`);
      else if (res.stop !== 'crash') console.log(`${res.grade.ok ? 'PASS' : 'FAIL'} ${res.task}#${res.attempt} ${res.seconds}s tools=${res.toolCalls} errs=${res.toolErrors} editErr=${res.editFailures} :: ${res.grade.detail}`);
      return res;
    },
    { outageRetries, outageWaitMs, outageStop },
  );

  const summary = buildSummary(label, creds.model, results, { stoppedEarly, notRun: notRun || undefined });
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(path.join(RESULTS_DIR, `${label}.json`), JSON.stringify(summary, null, 2));
  const rate = summary.passRate === null ? 'no counted attempts' : `${summary.passed}/${summary.counted} (${Math.round(summary.passRate * 100)}%)`;
  console.log(`\npass ${rate}  outages ${summary.outages.attempts} (retried ${summary.outages.retried})  median ${summary.medianSeconds}s  mean tools ${summary.meanToolCalls?.toFixed(1) ?? 'n/a'}  tool errors ${summary.totalToolErrors}`);
  if (stoppedEarly) console.log(`STOPPED: ${stoppedEarly}`);
  if (!existsSync(RESULTS_DIR)) mkdirSync(RESULTS_DIR);
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
