import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentId } from '@/lib/agents/outside/types';
import { getMeta, setMeta, storeBackfilled, usageEnabled } from './ledger';
import type { UsageEntry } from './types';

/**
 * One-time fill of the usage record from what the earlier versions left on disk: run records (one total per run, so estimated) and
 * the event logs (one line per model reply, so exact where the provider gave its counts). Runs in the background at start and is
 * recorded as done, so it never runs twice. Test and benchmark folders are left out.
 */

const DONE_KEY = 'backfill_v1';
const TEMPORARY_ROOTS = [os.tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];

/** A folder a test or a temporary run used: it is not the person's work. */
export function isTestFolder(folder: string): boolean {
  if (folder.includes('codoptic-agent-bench')) return true;
  return TEMPORARY_ROOTS.some((root) => folder === root || folder.startsWith(`${root}/`));
}

/** The state folder that holds the run records (`_runs`) and the event logs (`_events`). */
export const backfillRoot = (): string => process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects');

interface RunRecord { runId: string; projectRoot: string; projectName: string; model?: string; tokens: number; updatedAt: number }

async function readRunRecords(dir: string): Promise<RunRecord[]> {
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const records: RunRecord[] = [];
  for (const name of names.filter((item) => item.endsWith('.json'))) {
    try {
      const value = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8')) as Partial<RunRecord>;
      if (typeof value.runId === 'string' && typeof value.projectRoot === 'string' && typeof value.tokens === 'number' && typeof value.updatedAt === 'number') {
        records.push({ runId: value.runId, projectRoot: value.projectRoot, projectName: String(value.projectName ?? ''), model: value.model, tokens: value.tokens, updatedAt: value.updatedAt });
      }
    } catch {
      // A record that cannot be read is left out, not guessed at.
    }
  }
  return records;
}

interface TurnLine { sequence?: number; runId?: string; createdAt?: number; payload?: { promptTokens?: number; completionTokens?: number; toolCalls?: unknown; ms?: number; model?: unknown; provider?: unknown } }

/** The event logs' model replies. A line is JSON after any prefix; a line that does not parse is skipped. */
async function readTurns(dir: string, runs: Map<string, RunRecord>): Promise<{ entries: Array<{ key: string; entry: UsageEntry }>; runsWithTurns: Set<string> }> {
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const entries: Array<{ key: string; entry: UsageEntry }> = [];
  const runsWithTurns = new Set<string>();
  for (const name of names.filter((item) => item.endsWith('.jsonl'))) {
    const text = await fs.readFile(path.join(dir, name), 'utf8').catch(() => '');
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index++) {
      const current = lines[index] ?? '';
      const start = current.indexOf('{');
      if (start < 0 || !current.includes('"model.turn"')) continue;
      let line: TurnLine & { type?: string };
      try {
        line = JSON.parse(current.slice(start)) as TurnLine & { type?: string };
      } catch {
        continue;
      }
      if (line.type !== 'model.turn' || !line.payload) continue;
      const run = line.runId ? runs.get(line.runId) : undefined;
      // A turn of a run whose folder was a test folder is left out. A turn whose run record is gone cannot be checked, so it is kept.
      if (run && isTestFolder(run.projectRoot)) continue;
      if (line.runId) runsWithTurns.add(line.runId);
      const { promptTokens, completionTokens } = line.payload;
      const provided = typeof promptTokens === 'number' && typeof completionTokens === 'number';
      const key = `event:${name}:${line.sequence ?? index}`;
      entries.push({
        key,
        entry: {
          at: typeof line.createdAt === 'number' ? line.createdAt : Date.now(),
          kind: 'chat',
          agent: 'codoptic' as AgentId,
          provider: typeof line.payload.provider === 'string' ? line.payload.provider : 'unknown',
          model: typeof line.payload.model === 'string' ? line.payload.model : 'unknown',
          project: run?.projectName,
          runId: line.runId,
          inputTokens: provided ? promptTokens : 0,
          outputTokens: provided ? completionTokens : 0,
          ms: typeof line.payload.ms === 'number' ? line.payload.ms : undefined,
          tools: Array.isArray(line.payload.toolCalls) ? line.payload.toolCalls.filter((name): name is string => typeof name === 'string') : undefined,
          estimated: !provided,
        },
      });
    }
  }
  return { entries, runsWithTurns };
}

export interface BackfillResult { added: number; skipped: boolean }

/** Runs the fill once. A second call finds the mark and adds nothing; the row keys stop a repeat even without the mark. */
export async function runUsageBackfill(): Promise<BackfillResult> {
  if (!usageEnabled() || getMeta(DONE_KEY) === 'done') return { added: 0, skipped: true };
  const root = backfillRoot();
  const records = await readRunRecords(path.join(root, '_runs'));
  const runs = new Map(records.map((record) => [record.runId, record]));
  const { entries: turns, runsWithTurns } = await readTurns(path.join(root, '_events'), runs);
  // A run that has its turns is counted from them, so its total is not added a second time.
  const totals = records
    .filter((record) => !runsWithTurns.has(record.runId) && record.tokens > 0 && !isTestFolder(record.projectRoot))
    .map((record) => ({
      key: `run:${record.runId}`,
      entry: {
        at: record.updatedAt,
        kind: 'chat' as const,
        agent: 'codoptic' as AgentId,
        provider: 'unknown',
        model: record.model ?? 'unknown',
        project: record.projectName,
        runId: record.runId,
        // The record keeps one total for the run, so it is counted as input and marked as an estimate.
        inputTokens: record.tokens,
        outputTokens: 0,
        estimated: true,
      },
    }));
  const added = storeBackfilled([...totals, ...turns]);
  setMeta(DONE_KEY, 'done');
  return { added, skipped: false };
}

/** Starts the fill a few seconds after the server starts, in the background. */
export function startUsageBackfill(): void {
  setTimeout(() => {
    runUsageBackfill()
      .then((result) => {
        if (!result.skipped) console.info(`[usage] backfill added ${result.added} rows`);
      })
      .catch((error: unknown) => console.error('[usage] backfill did not finish', error instanceof Error ? error.message : 'failed'));
  }, 5_000);
}
