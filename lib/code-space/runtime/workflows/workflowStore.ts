import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Files of one workflow run, in `<runsDir>/<run-id>/`: `run.json` for the run and one `<step>.json` for each step that
 * finished (`<step>.<item>.json` for an item of a per-item step). A step's record is reused on resume only when its key
 * still matches, so a changed step, or a changed input, runs again.
 */

export const RUN_ID = /^wf-[a-z0-9-]{3,60}$/;
const SAFE_NAME = /^[a-z0-9][a-z0-9.-]{0,79}$/;

export type RunStatus = 'running' | 'done' | 'failed' | 'stopped' | 'paused_limit';

/** What a step needs to be drawn, saved and drafted again: its definition as it ran. */
export interface StepMeta {
  id: string;
  needs: string[];
  each?: string;
  mode: 'read' | 'write';
  files?: string[];
  check: { kind: 'text' } | { kind: 'list' } | { kind: 'review'; what: string } | { kind: 'command'; commands: string[] };
  does: string;
  inputs: string[];
}

export interface RunRecord {
  runId: string;
  workflow: string;
  inputs: Record<string, string>;
  status: RunStatus;
  startedAt: number;
  updatedAt: number;
  steps: StepMeta[];
  /** The conversation the run was started in, so Needs you can open it. Missing for a run recorded before this was kept. */
  sessionId?: string;
  /** Commands waiting for the person's OK, with the key to send back as `approved`. Empty once they are answered. */
  approvals?: Array<{ node: string; command: string; key: string }>;
}

export interface NodeRecord {
  /** `id`, or `id.<index>` for an item. */
  node: string;
  step: string;
  key: string;
  state: 'done' | 'failed' | 'stopped' | 'skipped';
  result?: string;
  list?: unknown[];
  branch?: string;
  changedFiles?: string[];
  /** The merge commit that brought this node's branch into the project, once merged. Undo reverts it. */
  mergeCommit?: string;
  /** The project's commit and the model the run asked for, when this step ran. A resume checks them before it reuses the step. */
  commit?: string;
  model?: string;
  detail?: string;
  finishedAt: number;
}

export function newRunId(now = Date.now()): string {
  return `wf-${now.toString(36)}-${randomBytes(3).toString('hex')}`;
}

function runFolder(runsDir: string, runId: string): string {
  if (!RUN_ID.test(runId)) throw new Error(`not a workflow run id: ${runId.slice(0, 80)}`);
  return path.join(runsDir, runId);
}

function nodeFile(node: string): string {
  if (!SAFE_NAME.test(node)) throw new Error(`not a step file name: ${node.slice(0, 80)}`);
  return `${node}.json`;
}

/** Writes through a temporary file, so a crash mid-write never leaves half a record that a resume would trust. */
function writeJson(file: string, value: unknown): void {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function saveRun(runsDir: string, run: RunRecord): void {
  const folder = runFolder(runsDir, run.runId);
  mkdirSync(folder, { recursive: true });
  writeJson(path.join(folder, 'run.json'), { ...run, updatedAt: Date.now() });
}

export function saveNode(runsDir: string, runId: string, record: NodeRecord): void {
  const folder = runFolder(runsDir, runId);
  mkdirSync(folder, { recursive: true });
  writeJson(path.join(folder, nodeFile(record.node)), record);
}

export function loadRun(runsDir: string, runId: string): { run: RunRecord; nodes: Map<string, NodeRecord> } | null {
  if (!RUN_ID.test(runId)) return null;
  const folder = runFolder(runsDir, runId);
  const run = readJson<RunRecord>(path.join(folder, 'run.json'));
  if (!run || run.runId !== runId) return null;
  const nodes = new Map<string, NodeRecord>();
  for (const file of readdirSync(folder)) {
    if (file === 'run.json' || !file.endsWith('.json') || file.endsWith('.tmp')) continue;
    const record = readJson<NodeRecord>(path.join(folder, file));
    if (record && typeof record.node === 'string' && typeof record.key === 'string') nodes.set(record.node, record);
  }
  return { run, nodes };
}

export interface RunListing {
  runId: string;
  workflow: string;
  status: RunStatus;
  updatedAt: number;
}

/** The runs of one project, newest first, for the /workflows list and for Resume. */
export function listRuns(runsDir: string): RunListing[] {
  let names: string[];
  try {
    names = readdirSync(runsDir);
  } catch {
    return [];
  }
  const out: RunListing[] = [];
  for (const name of names) {
    const loaded = loadRun(runsDir, name);
    if (loaded) out.push({ runId: loaded.run.runId, workflow: loaded.run.workflow, status: loaded.run.status, updatedAt: loaded.run.updatedAt });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}
