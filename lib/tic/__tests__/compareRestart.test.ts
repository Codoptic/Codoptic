/** A comparison cut off by a restart continues with its finished runs kept; a comparison that throws says so in the chat. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const flags = vi.hoisted(() => ({ throwNext: false }));
vi.mock('../agents/compareAgent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../agents/compareAgent')>();
  return {
    ...actual,
    compareAgent: async (options: Parameters<typeof actual.compareAgent>[0]) => {
      if (flags.throwNext) { flags.throwNext = false; throw new Error('the evals folder is full'); }
      return actual.compareAgent(options);
    },
  };
});

import { agentTools, compareRestart, noticeRestartedComparisons, type AgentToolDeps } from '../tools/agents';
import { blankAgent } from '../agents/agentFile';
import { putAgent } from '../agents/agentRoutine';
import { keepVersion } from '../agents/agentStore';
import { loadStore } from '../../evals/store';
import { continueJob, listJobs, registerRestart, stopJob, waitForJobEnd, type Job } from '../jobs';
import { readThread, listTics, saveTic, ticFolder } from '../store';
import type { TicTool, ToolContext } from '../tool';

const named = (tools: TicTool[], name: string) => tools.find((tool) => tool.spec.name === name) as TicTool;
const ctx = (ticId: string) => ({ ticId, via: 'mac' }) as ToolContext;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function twoVersions(name: string) {
  const tic = await saveTic({ name, colour: 'teal', about: 'Test.' });
  const base = blankAgent({ name, purpose: 'Test.', instructions: 'NEW: send the numbers', tools: [], examples: [{ input: 'Week 1', expected: 'Numbers' }, { input: 'Week 2', expected: 'Numbers' }], starts: ['asked'] });
  await keepVersion(tic.id, { ...base, instructions: 'OLD: say nothing', version: 1 });
  const { name: _name, ...spec } = base;
  await putAgent(tic.id, { ...spec, paused: true });
  return tic;
}

const compareJobs = async (ticId: string) => (await listJobs(ticId)).filter((job) => job.kind === 'compare');
async function endedCompare(ticId: string): Promise<Job> {
  const job = (await compareJobs(ticId)).at(-1)!;
  await waitForJobEnd(job.id);
  return (await compareJobs(ticId)).find((item) => item.id === job.id)!;
}

describe('a comparison that throws tells its chat', () => {
  let folder = '';
  beforeAll(async () => { folder = await mkdtemp(path.join(os.tmpdir(), 'compare-throw-')); process.env.CODOPTIC_STATE_DIR = folder; });
  afterAll(async () => { delete process.env.CODOPTIC_STATE_DIR; await rm(folder, { recursive: true, force: true }); });

  it('the error is written in the chat, and the job is failed', async () => {
    const tic = await twoVersions('Throws');
    const tools = agentTools({ ask: async () => '{"passed": true}', connected: () => [], runExample: async () => 'Numbers' });
    flags.throwNext = true;
    await named(tools, 'compare_agent').run({ runs: 1 }, ctx(tic.id));
    const job = await endedCompare(tic.id);
    expect(job.state).toBe('failed');
    const told = (await readThread(tic.id)).filter((entry) => entry.role === 'tic' && entry.text.includes('the comparison stopped with an error: the evals folder is full'));
    expect(told).toHaveLength(1);
  });
});

describe('a comparison cut off by a restart continues where it stopped', () => {
  let folder = '';
  beforeAll(async () => { folder = await mkdtemp(path.join(os.tmpdir(), 'compare-restart-')); process.env.CODOPTIC_STATE_DIR = folder; });
  afterAll(async () => { delete process.env.CODOPTIC_STATE_DIR; await rm(folder, { recursive: true, force: true }); });

  it('the chat is told once how many runs finished; Continue runs only the rest and keeps the finished ones', async () => {
    const tic = await twoVersions('Restarted');
    let slow = true;
    let calls = 0;
    const runExample = async (instruction: string) => {
      calls += 1;
      if (slow && calls > 6) await sleep(300);
      return instruction.includes('NEW') ? 'Numbers' : 'nothing';
    };
    const deps: AgentToolDeps = { ask: async () => '{"passed": true}', connected: () => [], allTools: () => [], runExample };
    await named(agentTools(deps), 'compare_agent').run({ runs: 5 }, ctx(tic.id));
    const started = (await compareJobs(tic.id)).at(-1)!;
    await vi.waitFor(async () => expect((await listJobs(tic.id)).find((item) => item.id === started.id)?.progress).toMatch(/runs done/), { timeout: 10_000 });
    await stopJob(tic.id, started.id);
    await waitForJobEnd(started.id);

    // The restart: the job is still marked running on disk, with no process behind it.
    const file = path.join(ticFolder(tic.id), 'jobs.json');
    const saved = JSON.parse(await readFile(file, 'utf8')) as { jobs: Job[] };
    const row = saved.jobs.find((item) => item.id === started.id)!;
    row.state = 'lost';
    row.progress = 'Tic stopped before this finished.';
    await writeFile(file, JSON.stringify(saved));

    await noticeRestartedComparisons(tic.id);
    await noticeRestartedComparisons(tic.id);
    const notices = (await readThread(tic.id)).filter((entry) => entry.role === 'tic' && entry.text.includes('Tic restarted while “Compare Restarted” was running'));
    expect(notices).toHaveLength(1);
    const store = await loadStore(`tic:${tic.id}:Restarted`);
    const finishedBefore = store.records.filter((record) => ['pass', 'fail', 'error', 'unjudged'].includes(record.outcome)).length;
    expect(notices[0]!.text).toContain(`${finishedBefore} of 20 runs had finished`);
    expect(finishedBefore).toBeGreaterThan(0);
    expect(finishedBefore).toBeLessThan(20);

    // Continue: the same job row, with only the unfinished runs run again.
    slow = false;
    registerRestart('compare', compareRestart(deps));
    const lost = (await compareJobs(tic.id)).find((item) => item.id === started.id)!;
    const before = calls;
    const result = await continueJob(tic.id, lost);
    expect('started' in result).toBe(true);
    const ended = await endedCompare(tic.id);
    expect(ended.id).toBe(started.id);
    expect(ended.state).toBe('done');
    expect(calls - before).toBe(20 - finishedBefore);
    const after = await loadStore(`tic:${tic.id}:Restarted`);
    expect(after.records.filter((record) => ['pass', 'fail', 'error', 'unjudged'].includes(record.outcome))).toHaveLength(20);
    expect((await compareJobs(tic.id)).length).toBe(1);
    expect((await listTics()).some((item) => item.id === tic.id)).toBe(true);
  }, 60_000);
});
