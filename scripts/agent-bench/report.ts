/**
 * Writes one Markdown table for one or two bench runs.
 *
 *   npx tsx scripts/agent-bench/report.ts <label> [<label>] [--out name]
 *
 * With two labels the first is the baseline and the second the candidate, and each task gets a verdict: better, worse or
 * can't tell (Fisher's exact test, see stats.ts). The table and the file go to scripts/agent-bench/results/, which is not committed.
 * Old result files are read as they are: a field they do not have shows as "not recorded", never as zero.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareOutcomes, repeatsForClearSplit, type Comparison } from './stats';
import { buildSummary, type Summary } from './summary';
import type { TaskResult } from './runTask';

const RESULTS = path.join(path.resolve(fileURLToPath(import.meta.url), '../../..'), 'scripts', 'agent-bench', 'results');

export function loadRun(label: string): { label: string; model: string; results: TaskResult[]; file: string } {
  const file = path.join(RESULTS, `${label}.json`);
  const raw = JSON.parse(readFileSync(file, 'utf8')) as { model?: string; results?: TaskResult[] };
  const results = raw.results ?? [];
  const model = raw.model ?? results.find((result) => result.modelsByTurn?.length)?.modelsByTurn?.[0] ?? 'not recorded';
  return { label, model, results, file };
}

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const seconds = (value: number | null | undefined) => (typeof value === 'number' ? `${value}` : 'n/a');
const money = (value: number | null) => (value === null ? 'not recorded' : `$${value.toFixed(4)}`);

function scoresText(summary: Summary, task: string): string {
  const entry = summary.perTask[task];
  if (!entry) return '-';
  const marks = entry.scores.map((score) => (score === 'pass' ? 'P' : score === 'fail' ? 'F' : 'O'));
  return `${marks.join(' ')} (${entry.passes}/${entry.counted})`;
}

function secondsText(summary: Summary, task: string): string {
  const entry = summary.perTask[task];
  if (!entry || entry.medianSeconds === null) return '-';
  const range = entry.secondsRange ? `${entry.secondsRange[0]}-${entry.secondsRange[1]}` : 'n/a';
  return `${entry.medianSeconds} (${range})`;
}

function timeSplitText(summary: Summary): string {
  const split = summary.timeSplit;
  if (!split) return 'not recorded';
  const part = (value: number | null) => (value === null ? 'n/a' : `${Math.round(value / 1000)}`);
  return `model ${part(split.modelMs)} · tools ${part(split.toolMs)} · person ${part(split.personMs)} · harness ${part(split.harnessMs)} (s)`;
}

function verdictText(comparison: Comparison): string {
  const repeats = comparison.verdict === "can't tell" && comparison.repeatsToDecide !== null ? `; about ${comparison.repeatsToDecide} repeats per label at these rates` : '';
  return `${comparison.verdict}, p = ${comparison.p.toFixed(3)}${repeats}; a clean split needs ${comparison.repeatsForClearSplit}`;
}

export function buildReport(labels: string[]): string {
  const runs = labels.map(loadRun);
  const summaries = runs.map((run) => buildSummary(run.label, run.model, run.results));
  const tasks = [...new Set(runs.flatMap((run) => run.results.map((result) => result.task)))].sort();
  const warnings: string[] = [];
  for (const summary of summaries) {
    if (summary.models.length > 1) warnings.push(`\`${summary.label}\` mixes models: ${summary.models.join(', ')}. Its turns are not one model.`);
    if (summary.outages.attempts) warnings.push(`\`${summary.label}\`: ${summary.outages.attempts} attempt(s) ended on a provider outage (${Object.entries(summary.outages.kinds).map(([kind, n]) => `${kind} ${n}`).join(', ')}). They are not counted as passes or fails.`);
    if (summary.stoppedEarly) warnings.push(`\`${summary.label}\`: ${summary.stoppedEarly}`);
  }
  if (runs.length === 2) {
    const [a, b] = summaries as [Summary, Summary];
    if (a.models.join() !== b.models.join()) warnings.push(`The two labels used different models (${a.models.join(', ') || 'none recorded'} against ${b.models.join(', ') || 'none recorded'}). A difference may come from the model, not the change.`);
  }
  const header = ['Task', ...summaries.flatMap((summary) => [`${summary.label}: scores`, `${summary.label}: median s (range)`])];
  if (runs.length === 2) header.push('Verdict (candidate against baseline)');
  const rows: string[][] = [];
  for (const task of tasks) {
    const row = [task];
    for (const summary of summaries) row.push(scoresText(summary, task), secondsText(summary, task));
    if (runs.length === 2) {
      const counted = (summary: Summary) => (summary.perTask[task]?.scores ?? []).filter((score) => score !== 'outage').map((score) => score === 'pass');
      const comparison = compareOutcomes(counted(summaries[0]!), counted(summaries[1]!));
      row.push(verdictText(comparison));
    }
    rows.push(row);
  }
  const all = ['All tasks'];
  for (const summary of summaries) {
    all.push(summary.passRate === null ? 'no counted attempts' : `${summary.passed}/${summary.counted} (${Math.round(summary.passRate * 100)}%)`, `${seconds(summary.medianSeconds)} median`);
  }
  if (runs.length === 2) all.push('');
  rows.push(all);
  const other = (label: string, cells: string[]) => [label, ...cells];
  rows.push(other('Outages (not counted)', summaries.flatMap((summary) => [`${summary.outages.attempts} attempt(s), ${summary.outages.retried} retried`, '']).concat(runs.length === 2 ? [''] : [])));
  rows.push(other('Time split, summed', summaries.flatMap((summary) => [timeSplitText(summary), '']).concat(runs.length === 2 ? [''] : [])));
  rows.push(other('Turns, repeated reads, writes', summaries.flatMap((summary) => [`${summary.turns} turns, ${summary.repeatedReads ?? 'not recorded'} repeated reads, ${summary.writeCalls ?? 'not recorded'} writes`, '']).concat(runs.length === 2 ? [''] : [])));
  rows.push(other('Cost and tokens', summaries.flatMap((summary) => [`${money(summary.costUsd)}${summary.costPerPass === null ? '' : `, ${money(summary.costPerPass)} per pass`}; in ${summary.tokensIn ?? 'not recorded'}, out ${summary.tokensOut ?? 'not recorded'}`, '']).concat(runs.length === 2 ? [''] : [])));
  // An old file records only the model asked for, so say that instead of implying the answering model is known.
  const answering = summaries.map((summary, i) => (summary.models.length ? summary.models.join(', ') : `${runs[i]!.model} (requested; per-turn model not recorded)`));
  rows.push(other('Models answering', answering.flatMap((text) => [text, '']).concat(runs.length === 2 ? [''] : [])));
  const lines = [
    `# Bench report: ${labels.join(' vs ')}`,
    '',
    ...warnings.map((warning) => `- ${warning}`),
    ...(warnings.length ? [''] : []),
    `| ${header.map(cell).join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
    '',
    runs.length === 2
      ? `Verdict rule: Fisher's exact test, two-sided, alpha 0.05, per task on counted attempts. A clean split needs ${repeatsForClearSplit()} repeats per label, so fewer repeats cannot reach better or worse.`
      : 'Scores: P pass, F fail, O provider outage (not counted). Median seconds over counted attempts, with the range.',
  ];
  return lines.join('\n') + '\n';
}

function main() {
  const argv = process.argv.slice(2);
  const outIndex = argv.indexOf('--out');
  const out = outIndex >= 0 ? argv[outIndex + 1] : undefined;
  const labels = argv.filter((arg, i) => !arg.startsWith('--') && (outIndex < 0 || i !== outIndex + 1));
  if (!labels.length || labels.length > 2) throw new Error('usage: report.ts <label> [<label>] [--out name]');
  const file = path.join(RESULTS, `report-${out ?? labels.join('-vs-')}.md`);
  writeFileSync(file, buildReport(labels));
  console.log(file);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
