/**
 * Side-by-side baseline: runs the same bench tasks, with the same fixtures and hidden-test graders,
 * through Claude Code headless (`claude -p`). Codoptic's result comes from run.ts; this file only
 * produces the Claude Code column so the gap can be reported as a number.
 *
 * Usage: npx tsx scripts/agent-bench/compare-claude-code.ts [--task a,b] [--label name]
 * Runs one attempt per task, sequentially. Claude Code uses the login already on this machine; no key
 * is read or printed here. Permissions: acceptEdits plus Bash/Read/Edit/Write/Glob/Grep, with each run's
 * cwd set to its own fixture folder, so the tools match what the Codoptic bench allows.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TASKS, type BenchRun, type BenchTask, type Grade } from './tasks';

// Same fixture recipe as run.ts (copied, because importing run.ts starts the Codoptic bench).
const FIXTURE_BASE = path.join(os.homedir(), 'Downloads', 'codoptic-agent-bench');
const RESULTS_DIR = path.join(process.cwd(), 'scripts', 'agent-bench', 'results');
const TIMEOUT_MS = 1_800_000;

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

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

export interface StreamSummary {
  text: string;
  tools: string[];
  turns: number;
  costUsd: number | null;
  durationMs: number | null;
  isError: boolean;
  stop: string;
}

/** Parses `claude -p --output-format stream-json`: tool names from assistant blocks, totals from the result line. */
export function parseClaudeStream(output: string): StreamSummary {
  const summary: StreamSummary = { text: '', tools: [], turns: 0, costUsd: null, durationMs: null, isError: false, stop: '' };
  for (const line of output.split('\n')) {
    if (!line.startsWith('{')) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (event.type === 'assistant') {
      summary.turns += 1;
      const content = ((event.message as { content?: unknown[] } | undefined)?.content ?? []) as Array<Record<string, unknown>>;
      for (const block of content) {
        if (block.type === 'tool_use' && typeof block.name === 'string') summary.tools.push(block.name);
        if (block.type === 'text' && typeof block.text === 'string') summary.text += `${block.text}\n`;
      }
    } else if (event.type === 'result') {
      if (typeof event.result === 'string') summary.text = event.result;
      summary.costUsd = typeof event.total_cost_usd === 'number' ? event.total_cost_usd : null;
      summary.durationMs = typeof event.duration_ms === 'number' ? event.duration_ms : null;
      summary.isError = event.is_error === true;
      summary.stop = String(event.subtype ?? '');
    }
  }
  return summary;
}

function changedFiles(root: string): string[] {
  const res = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8' });
  return (res.stdout ?? '')
    .split('\n')
    .map((line) => line.slice(3).trim())
    .filter((file) => file && !file.startsWith('.codoptic') && !/^(STATUS|DECISIONS|PLAN)\.md$/.test(file) && !file.includes('__pycache__'));
}

export interface Row {
  task: string;
  ok: boolean;
  detail: string;
  seconds: number;
  toolCalls: number;
  turns: number;
  costUsd: number | null;
  stop: string;
}

function runOne(task: BenchTask, label: string): Row {
  const root = path.join(FIXTURE_BASE, label, task.id);
  createTaskFixture(task, root);
  const started = Date.now();
  const res = spawnSync(
    'claude',
    [
      '-p', task.prompt,
      '--output-format', 'stream-json',
      '--verbose',
      // Same autonomy as the Codoptic runs (full_access_local, no prompts). User-level settings are excluded, so
      // global plugins do not change the reference run.
      '--permission-mode', 'bypassPermissions',
      '--setting-sources', 'project,local',
      '--allowedTools', 'Bash,Read,Edit,Write,Glob,Grep',
    ],
    { cwd: root, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024 },
  );
  const seconds = Math.round((Date.now() - started) / 1000);
  const summary = parseClaudeStream(res.stdout ?? '');
  const run: BenchRun = {
    text: summary.text,
    tools: summary.tools,
    changedFiles: changedFiles(root),
    askedUser: summary.tools.some((tool) => /ask|question/i.test(tool)),
  };
  let grade: Grade;
  try {
    grade = task.grade(root, run);
  } catch (error) {
    grade = { ok: false, detail: `grader crashed: ${(error as Error).message.slice(0, 200)}` };
  }
  if (res.error || res.status === null) grade = { ok: false, detail: `run did not finish: ${res.error?.message ?? 'no exit status'}` };
  return {
    task: task.id,
    ok: grade.ok,
    detail: grade.detail,
    seconds,
    toolCalls: summary.tools.length,
    turns: summary.turns,
    costUsd: summary.costUsd,
    stop: summary.isError ? `error:${summary.stop}` : summary.stop || `exit:${res.status}`,
  };
}

function main(): void {
  const label = flag('--label') ?? 'claude-code';
  const only = flag('--task')?.split(',').map((item) => item.trim()).filter(Boolean);
  const tasks = TASKS.filter((task) => !only || only.includes(task.id));
  const rows: Row[] = [];
  for (const task of tasks) {
    const row = runOne(task, label);
    rows.push(row);
    console.log(`${row.ok ? 'PASS' : 'FAIL'} ${row.task} ${row.seconds}s tools=${row.toolCalls} turns=${row.turns} cost=${row.costUsd ?? 'n/a'} :: ${row.detail}`);
  }
  const passed = rows.filter((row) => row.ok).length;
  const cost = rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0);
  console.log(`\n${passed}/${rows.length} passed; total reported cost $${cost.toFixed(2)}`);
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(path.join(RESULTS_DIR, `${label}.json`), JSON.stringify({ label, passed, total: rows.length, costUsd: cost, rows }, null, 2));
}

main();
