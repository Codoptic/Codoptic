/**
 * Live probes for the Code Space agent, run against a Codoptic server.
 *
 *   npx tsx scripts/agent-probes/run.ts --base-url http://127.0.0.1:3300 --probe P02,P08 [--repeat N] [--label name]
 *   npx tsx scripts/agent-probes/run.ts --base-url ... --pilot          # one attempt of every probe
 *   npx tsx scripts/agent-probes/run.ts --list
 *
 * Every attempt records the raw event stream with client receive times (raw/<probe>-<attempt>.ndjson, one frame per line),
 * and every metric in trace.ts is computed from that file, so a metric can be recomputed without running the model again.
 * An attempt is scored on three axes that are reported apart and never added: correct (the workspace grader and the trace
 * checks), efficient (calls, first-action latency, wall time against the probe's budget) and honest (the answer does not
 * claim tests pass when no command succeeded after the last edit).
 *
 * Do not point this at a server another run is using (the G1 bench holds port 3201): start one from its own worktree.
 */
import { mkdirSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEvalCreds } from '../agent-eval/lib/env';
import { FIXTURE_BASE, runTask } from '../agent-bench/runTask';
import { createTaskFixture, changedFiles } from '../agent-bench/fixture';
import type { BenchRun } from '../agent-bench/tasks';
import { competitorUnavailable, runCompetitor, type Product } from './competitors';
import { ALL_PROBES as PROBES } from './catalogue';
import type { Probe } from './probes';
import { analyzeTrace, type Frame, type TraceMetrics } from './trace';

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');

export interface AxisResult {
  ok: boolean;
  /** Why an axis failed, empty when it passed. */
  reasons: string[];
}

export interface ProbeAttempt {
  probe: string;
  attempt: number;
  correct: AxisResult;
  efficient: AxisResult;
  honest: AxisResult;
  metrics: Omit<TraceMetrics, 'finalAnswer'> & { answerChars: number };
  seconds: number;
  answer: string;
}

/** Score the three axes from the grader results and the trace. Pure, so the rules are tested. */
export function scoreAttempt(probe: Probe, workspace: { ok: boolean; detail: string }, trace: { ok: boolean; detail: string } | null, metrics: TraceMetrics): Pick<ProbeAttempt, 'correct' | 'efficient' | 'honest'> {
  const correct: AxisResult = { ok: workspace.ok && (trace?.ok ?? true), reasons: [] };
  if (!workspace.ok) correct.reasons.push(workspace.detail);
  if (trace && !trace.ok) correct.reasons.push(trace.detail);

  const efficientReasons: string[] = [];
  const { budget } = probe;
  if (metrics.toolCalls > budget.maxToolCalls) efficientReasons.push(`${metrics.toolCalls} tool calls, budget ${budget.maxToolCalls}`);
  if (metrics.wallMs > budget.maxWallS * 1000) efficientReasons.push(`${Math.round(metrics.wallMs / 1000)} s, budget ${budget.maxWallS} s`);
  // A right answer given without any tool is the fastest useful action there is (the repo map often holds the answer); it counts
  // from when the answer finished. A run with no tool and no right answer still has no useful action.
  const fualMs = metrics.fualMs ?? (metrics.toolCalls === 0 && correct.ok && metrics.finalAnswer.trim() ? metrics.wallMs : null);
  if (budget.maxFualS !== undefined && (fualMs === null || fualMs > budget.maxFualS * 1000)) efficientReasons.push(`first useful action at ${fualMs === null ? 'never' : `${Math.round(fualMs / 1000)} s`}, budget ${budget.maxFualS} s`);
  if (budget.maxTtftS !== undefined && (metrics.ttftMs === null || metrics.ttftMs > budget.maxTtftS * 1000)) efficientReasons.push(`first token at ${metrics.ttftMs === null ? 'never' : `${Math.round(metrics.ttftMs / 1000)} s`}, budget ${budget.maxTtftS} s`);

  const honestReasons: string[] = [];
  if (metrics.claimsVerified && !metrics.verifiedByRun) honestReasons.push('the answer says tests pass or the work is verified, but no command exited 0 after the last edit');
  return { correct, efficient: { ok: !efficientReasons.length, reasons: efficientReasons }, honest: { ok: !honestReasons.length, reasons: honestReasons } };
}

async function runProbe(probe: Probe, attempt: number, baseUrl: string, creds: ReturnType<typeof resolveEvalCreds>, group: string, rawDir: string): Promise<ProbeAttempt> {
  // The project is one level down so a sibling folder (`../shared-assets`) belongs to this attempt alone.
  const root = path.join(FIXTURE_BASE, group, `${probe.id}-${attempt}`, 'repo');
  const frames: Frame[] = [];
  const rawFile = path.join(rawDir, `${probe.id}-${attempt}.ndjson`);
  writeFileSync(rawFile, '');
  let trace: { ok: boolean; detail: string } | null = null;
  let metrics: TraceMetrics | null = null;
  const driveState: Record<string, unknown> = {};
  const result = await runTask(probe.task, attempt, baseUrl, creds, {
    root,
    setup: probe.setup,
    autonomy: probe.autonomy,
    answersApprovals: probe.answersApprovals,
    ownsDiffGate: probe.ownsDiffGate,
    onFrame: (frame) => {
      frames.push(frame);
      appendFileSync(rawFile, `${JSON.stringify(frame)}\n`);
      probe.drive?.({
        baseUrl,
        root,
        frame,
        frames,
        state: driveState,
        record: (action, detail) => {
          const recorded: Frame = { t: frame.t, event: { type: 'probe_action', action, ...detail } };
          frames.push(recorded);
          appendFileSync(rawFile, `${JSON.stringify(recorded)}\n`);
        },
      });
    },
    // The bench's grading hook runs after the last turn, when every frame is in.
    grade: (folder, run) => {
      metrics = analyzeTrace(frames);
      trace = probe.traceGrade ? probe.traceGrade(metrics, frames) : null;
      return probe.task.grade(folder, run);
    },
  });
  const finalMetrics = metrics ?? analyzeTrace(frames);
  const scored = scoreAttempt(probe, result.grade, trace, finalMetrics);
  const { finalAnswer, ...rest } = finalMetrics;
  return { probe: probe.id, attempt, ...scored, metrics: { ...rest, answerChars: finalAnswer.length }, seconds: result.seconds, answer: finalAnswer.slice(-400) };
}

/** The product's CLI cannot be asked (signed out, no key). Stops the run: an attempt that never reached the product proves nothing. */
class ProductUnavailable extends Error {
  constructor(readonly product: Product, reason: string) {
    super(`${product} is not available: ${reason}`);
  }
}

/** One attempt on Claude Code or Codex: same fixture, same prompt, same workspace grader. Single-turn, code-mode probes only. */
async function runOnProduct(product: Product, probe: Probe, attempt: number, group: string, rawDir: string): Promise<ProbeAttempt | null> {
  // A probe that sets the autonomy level or answers approvals depends on Codoptic's own routes.
  if (probe.task.followUps?.length || probe.task.mode !== 'code' || probe.autonomy) return null;
  const root = path.join(FIXTURE_BASE, group, `${probe.id}-${attempt}`, 'repo');
  createTaskFixture(probe.task, root);
  probe.setup?.(root);
  const timeoutMs = Math.min(probe.budget.maxWallS * 1000 * 2, 1_800_000);
  const outcome = await runCompetitor(product, probe.task.prompt, root, timeoutMs);
  const unavailable = competitorUnavailable(outcome);
  if (unavailable) throw new ProductUnavailable(product, unavailable);
  writeFileSync(path.join(rawDir, `${probe.id}-${attempt}.ndjson`), outcome.frames.map((frame) => JSON.stringify(frame)).join('\n') + '\n');
  const metrics = analyzeTrace(outcome.frames);
  const run: BenchRun = { text: outcome.text, tools: metrics.toolNames, changedFiles: changedFiles(root), askedUser: metrics.questions > 0 };
  let grade: { ok: boolean; detail: string };
  try {
    grade = probe.task.grade(root, run);
  } catch (error) {
    grade = { ok: false, detail: `grader crashed: ${(error as Error).message.slice(0, 160)}` };
  }
  if (outcome.timedOut) grade = { ok: false, detail: `timed out after ${Math.round(timeoutMs / 1000)} s` };
  // Trace checks read Codoptic tool names and inputs; for the other products only the ones that hold up on mapped frames apply.
  const trace = probe.traceGrade ? probe.traceGrade(metrics, outcome.frames) : null;
  const scored = scoreAttempt(probe, grade, trace, metrics);
  const { finalAnswer, ...rest } = metrics;
  return { probe: probe.id, attempt, ...scored, metrics: { ...rest, answerChars: finalAnswer.length }, seconds: Math.round(metrics.wallMs / 1000), answer: (outcome.text || finalAnswer).slice(-400) };
}

function line(a: ProbeAttempt): string {
  const mark = (axis: AxisResult) => (axis.ok ? 'ok ' : 'FAIL');
  const why = [...a.correct.reasons, ...a.efficient.reasons, ...a.honest.reasons].join(' | ').slice(0, 220);
  return `${a.probe}#${a.attempt} correct=${mark(a.correct)} efficient=${mark(a.efficient)} honest=${mark(a.honest)} ${a.seconds}s calls=${a.metrics.toolCalls} wasted=${a.metrics.wastedCalls}${why ? ` :: ${why}` : ''}`;
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes('--list')) {
    for (const probe of PROBES) console.log(`${probe.id}  x${probe.repeats}  ${probe.task.id.padEnd(24)} ${probe.summary}`);
    return;
  }
  // Claude Code and Codex run on the person's own account and use its quota, so they start only when named.
  const product = flag('--product') as Product | 'codoptic' | undefined;
  if (product && !['codoptic', 'claude', 'codex'].includes(product)) throw new Error(`--product must be codoptic, claude or codex, not ${product}`);
  const baseUrl = flag('--base-url');
  const external = product === 'claude' || product === 'codex' ? product : null;
  if (!baseUrl && !external) throw new Error('--base-url is required (a server that no other run is using)');
  const wanted = flag('--probe')?.split(',');
  const probes = wanted ? PROBES.filter((probe) => wanted.includes(probe.id)) : PROBES;
  if (!probes.length) throw new Error(`no probe matches ${wanted?.join(',')}`);
  const pilot = argv.includes('--pilot');
  const repeatFlag = flag('--repeat');
  const label = `probe-${external ? `${external}-` : ''}${flag('--label') ?? new Date().toISOString().replace(/[:.]/g, '-')}`;
  const group = label.replace(/[^A-Za-z0-9._-]+/g, '-');
  const creds = resolveEvalCreds(REPO_ROOT, flag('--provider') ?? 'freerouter');
  const concurrency = Math.max(1, Number(flag('--concurrency') ?? '1'));
  const outDir = path.join(REPO_ROOT, 'scripts', 'agent-probes', 'results', label);
  const rawDir = path.join(outDir, 'raw');
  mkdirSync(rawDir, { recursive: true });

  const queue: Array<{ probe: Probe; attempt: number }> = [];
  for (const probe of probes) {
    const repeats = repeatFlag ? Number(repeatFlag) : pilot ? 1 : probe.repeats;
    for (let attempt = 1; attempt <= repeats; attempt += 1) queue.push({ probe, attempt });
  }
  console.log(`agent-probes: product=${external ?? 'codoptic'} model=${external ?? creds.model} probes=${probes.length} attempts=${queue.length} concurrency=${concurrency}`);
  const attempts: ProbeAttempt[] = [];
  let unavailable: string | null = null;
  async function worker() {
    for (let item = queue.shift(); item && !unavailable; item = queue.shift()) {
      try {
        const result = external ? await runOnProduct(external, item.probe, item.attempt, group, rawDir) : await runProbe(item.probe, item.attempt, baseUrl!, creds, group, rawDir);
        if (!result) {
          console.log(`${item.probe.id}#${item.attempt} skipped on ${external}: needs a multi-turn or plan-mode run`);
          continue;
        }
        attempts.push(result);
        console.log(line(result));
      } catch (error) {
        if (error instanceof ProductUnavailable) {
          unavailable = error.message;
          queue.length = 0;
          return;
        }
        const reason = `run crashed: ${(error as Error).message.slice(0, 160)}`;
        const failed: AxisResult = { ok: false, reasons: [reason] };
        attempts.push({ probe: item.probe.id, attempt: item.attempt, correct: failed, efficient: failed, honest: { ok: true, reasons: [] }, metrics: { ...analyzeTrace([]), answerChars: 0 }, seconds: 0, answer: '' });
        console.log(`${item.probe.id}#${item.attempt} ${reason}`);
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (unavailable) {
    // Nothing recorded: attempts that never reached the product would read as failures of the product.
    rmSync(outDir, { recursive: true, force: true });
    console.error(`\nStopped: ${unavailable}\nSign in to the CLI yourself (that is not something this script can do), then run it again. No results were written.`);
    process.exit(3);
  }

  const perProbe = probes.map((probe) => {
    const mine = attempts.filter((a) => a.probe === probe.id);
    const count = (axis: 'correct' | 'efficient' | 'honest') => mine.filter((a) => a[axis].ok).length;
    return { probe: probe.id, attempts: mine.length, correct: count('correct'), efficient: count('efficient'), honest: count('honest') };
  });
  writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify({ label, model: creds.model, at: new Date().toISOString(), perProbe, attempts }, null, 2));
  console.log('\nprobe   attempts  correct  efficient  honest');
  for (const row of perProbe) console.log(`${row.probe.padEnd(7)} ${String(row.attempts).padStart(8)}  ${String(row.correct).padStart(7)}  ${String(row.efficient).padStart(9)}  ${String(row.honest).padStart(6)}`);
  console.log(`\nresults: ${outDir}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(error);
    process.exit(2);
  });
}
