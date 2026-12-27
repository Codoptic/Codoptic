import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushUsage, resetUsageForTests, setMeta, usageRows } from '../ledger';
import { isTestFolder, runUsageBackfill } from '../backfill';

const setupState = process.env.CODOPTIC_STATE_DIR;
let stateDir: string;
const ALL = { days: 36_500 };
const JUNE_2025 = Date.UTC(2025, 5, 1, 12);

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'usage-backfill-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  resetUsageForTests();
  await mkdir(path.join(stateDir, '_runs'), { recursive: true });
  await mkdir(path.join(stateDir, '_events'), { recursive: true });
  const run = (runId: string, projectRoot: string, tokens: number) => ({ version: 1, runId, sessionId: `s-${runId}`, projectRoot, projectName: path.basename(projectRoot), title: 't', mode: 'code', state: 'done', startedAt: JUNE_2025, updatedAt: JUNE_2025, model: 'mdl', tokens });
  await writeFile(path.join(stateDir, '_runs', 'a.json'), JSON.stringify(run('r1', '/Users/someone/Projects/Shop', 5000)));
  await writeFile(path.join(stateDir, '_runs', 'b.json'), JSON.stringify(run('r-temp', path.join(os.tmpdir(), 'scratch-project'), 700)));
  await writeFile(path.join(stateDir, '_runs', 'c.json'), JSON.stringify(run('r-bench', '/Users/someone/codoptic-agent-bench/case-1', 900)));
  await writeFile(path.join(stateDir, '_runs', 'd.json'), JSON.stringify(run('r2', '/Users/someone/Projects/Api', 120)));
  const turn = (runId: string, sequence: number, payload: Record<string, unknown>) =>
    JSON.stringify({ sequence, id: `${runId}-${sequence}`, type: 'model.turn', runId, createdAt: JUNE_2025, payload });
  await writeFile(
    path.join(stateDir, '_events', 'r2.jsonl'),
    [
      turn('r2', 1, { promptTokens: 100, completionTokens: 20, toolCalls: ['read_file'], ms: 900 }),
      'this line is not JSON and is skipped',
      turn('r2', 2, { promptTokens: 80, completionTokens: 10, toolCalls: [] }),
    ].join('\n') + '\n',
  );
  await writeFile(path.join(stateDir, '_events', 'r-temp.jsonl'), turn('r-temp', 1, { promptTokens: 9, completionTokens: 9 }) + '\n');
});

afterEach(async () => {
  resetUsageForTests();
  await rm(stateDir, { recursive: true, force: true });
  if (setupState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = setupState;
});

describe('usage backfill', () => {
  it('fills from run records and event logs, leaving out test folders', async () => {
    const result = await runUsageBackfill();
    expect(result).toEqual({ added: 3, skipped: false });
    const rows = usageRows(ALL);
    expect(rows.map((row) => row.project).sort()).toEqual(['Api', 'Api', 'Shop'].sort());
    const shop = rows.find((row) => row.project === 'Shop');
    expect(shop).toMatchObject({ inputTokens: 5000, outputTokens: 0, estimated: true, source: 'backfill' });
    const turns = rows.filter((row) => row.project === 'Api');
    expect(turns.map((row) => row.estimated)).toEqual([false, false]);
    expect(turns.find((row) => row.inputTokens === 100)?.tools).toEqual(['read_file']);
  });

  it('running it again adds nothing, and so does running it without the mark', async () => {
    await runUsageBackfill();
    const before = usageRows(ALL).length;
    expect((await runUsageBackfill()).skipped).toBe(true);
    expect(usageRows(ALL)).toHaveLength(before);
    setMeta('backfill_v1', 'not done');
    const again = await runUsageBackfill();
    expect(again.added).toBe(0);
    flushUsage();
    expect(usageRows(ALL)).toHaveLength(before);
  });

  it('treats temporary folders and the benchmark folder as test runs', () => {
    expect(isTestFolder(path.join(os.tmpdir(), 'x'))).toBe(true);
    expect(isTestFolder('/private/var/folders/ab/cd/T/x')).toBe(true);
    expect(isTestFolder('/Users/someone/codoptic-agent-bench/case')).toBe(true);
    expect(isTestFolder('/Users/someone/Projects/Shop')).toBe(false);
  });
});
