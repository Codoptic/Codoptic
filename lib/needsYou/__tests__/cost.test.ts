import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { needsYou } from '../collect';

/**
 * What one look at Needs you costs on a Mac with a few hundred runs. The fixture is written to a temporary state folder, so
 * the real one is not read. The budget is generous: the timing is printed so the number can be read.
 */
const RUNS = 400;
const states = ['done', 'done', 'done', 'failed', 'working', 'waiting', 'stopped'] as const;
let dir = '';
const saved = process.env.CODOPTIC_STATE_DIR;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'needs-cost-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  const runs = path.join(dir, '_runs');
  mkdirSync(runs, { recursive: true });
  const now = Date.now();
  for (let index = 0; index < RUNS; index += 1) {
    const state = states[index % states.length]!;
    const startedAt = now - index * 60_000;
    const record = {
      version: 1, runId: `run${String(index).padStart(4, '0')}`, sessionId: `sess${String(index % 150).padStart(4, '0')}`,
      projectRoot: `/work/project-${index % 6}`, projectName: `project-${index % 6}`, title: `Task number ${index} with a longer title to read`,
      request: 'Please change the thing in the repository so it works as the person asked, with tests', mode: 'code', state,
      note: state === 'failed' ? 'The check failed' : undefined, startedAt, updatedAt: startedAt + 30_000, endedAt: state === 'working' ? undefined : startedAt + 40_000,
      tokens: 1200, turns: 6, pid: 1,
    };
    writeFileSync(path.join(runs, `${record.runId}.json`), JSON.stringify(record));
  }
});

afterAll(() => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(dir, { recursive: true, force: true });
});

describe('Needs you cost with a few hundred runs', () => {
  it('reads the list in a few hundred milliseconds at most', async () => {
    await needsYou();
    const times: number[] = [];
    for (let round = 0; round < 3; round += 1) {
      const started = performance.now();
      await needsYou();
      times.push(performance.now() - started);
    }
    const median = [...times].sort((a, b) => a - b)[1]!;
    console.log(`[needsYou cost] ${RUNS} runs: median ${median.toFixed(1)} ms (rounds ${times.map((t) => t.toFixed(1)).join(', ')})`);
    expect(median).toBeLessThan(1000);
  });
});
