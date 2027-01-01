/** Try it keeps its last run, one press saves a row as an example, and Compare runs two versions with a blind judge. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentTools } from '../tools/agents';
import { blankAgent } from '../agents/agentFile';
import { putAgent } from '../agents/agentRoutine';
import { keepVersion } from '../agents/agentStore';
import { readLastTry } from '../agents/lastTry';
import { saveLastTryExample } from '../agents/saveExample';
import { listTics, saveTic } from '../store';
import { listJobs, stopJob, waitForJobEnd, type Job } from '../jobs';
import type { TicTool, ToolContext } from '../tool';

const named = (tools: TicTool[], name: string) => tools.find((tool) => tool.spec.name === name) as TicTool;
const ctx = (ticId: string, extra: Partial<ToolContext> = {}) => ({ ticId, via: 'mac', ...extra }) as ToolContext;

describe('Try it keeps its last run, and one press saves a row', () => {
  let folder = '';
  beforeAll(async () => { folder = await mkdtemp(path.join(os.tmpdir(), 'evals-tic-')); process.env.CODOPTIC_STATE_DIR = folder; });
  afterAll(async () => { delete process.env.CODOPTIC_STATE_DIR; await rm(folder, { recursive: true, force: true }); });

  async function agentTic(name: string, examples: Array<{ input: string; expected: string }>) {
    const tic = await saveTic({ name, colour: 'teal', about: 'Test.' });
    const { name: _name, ...spec } = blankAgent({ name, purpose: 'Test.', instructions: 'Answer the input.', tools: [], examples, starts: ['asked'] });
    await putAgent(tic.id, { ...spec, paused: true });
    return tic;
  }

  it('a one-off run on a new input is kept, and one press saves it with the run\'s answer as the expected result', async () => {
    const tic = await agentTic('Saver', [{ input: 'Hello', expected: 'A greeting' }]);
    const tools = agentTools({ ask: async () => '{"passed": false, "why": "Not a greeting."}', connected: () => [], runExample: async () => 'Goodbye, then.' });
    const ran = await named(tools, 'try_agent').run({ input: 'Bye' }, ctx(tic.id));
    expect(ran.failed).toBeUndefined();
    expect(ran.text).toMatch(/Nothing was sent or changed/);
    const last = await readLastTry(tic.id);
    expect(last?.examples[0]).toMatchObject({ input: 'Bye', output: 'Goodbye, then.', outcome: 'ran' });
    const saved = await saveLastTryExample(tic.id, 0);
    expect(saved.ok).toBe(true);
    const after = (await listTics()).find((item) => item.id === tic.id)!;
    expect(after.agent?.examples).toEqual([{ input: 'Hello', expected: 'A greeting' }, { input: 'Bye', expected: 'Goodbye, then.' }]);
  });

  it('a one-off input that is already an example is refused', async () => {
    const tic = await agentTic('Again', [{ input: 'Hello', expected: 'A greeting' }]);
    const tools = agentTools({ ask: async () => '{}', connected: () => [], runExample: async () => 'x' });
    const refused = await named(tools, 'try_agent').run({ input: 'Hello' }, ctx(tic.id));
    expect(refused.failed).toBe(true);
  });

  it('saving the same input twice is refused, and no run means nothing to save', async () => {
    const tic = await agentTic('Twice', [{ input: 'Hi', expected: 'Hi back' }]);
    expect((await saveLastTryExample(tic.id, 0)).ok).toBe(false);
    const tools = agentTools({ ask: async () => '{"passed": true, "why": "Met."}', connected: () => [], runExample: async () => 'Hi back' });
    await named(tools, 'try_agent').run({}, ctx(tic.id));
    expect((await saveLastTryExample(tic.id, 0)).ok).toBe(false);
  });

  it('an agent keeps at most ten examples, and saving an eleventh is refused', async () => {
    const examples = Array.from({ length: 10 }, (_, i) => ({ input: `in ${i}`, expected: `out ${i}` }));
    const tic = await agentTic('Full', examples);
    const tools = agentTools({ ask: async () => '{"passed": true, "why": "Met."}', connected: () => [], runExample: async () => 'fresh answer' });
    const ran = await named(tools, 'try_agent').run({ input: 'an eleventh input' }, ctx(tic.id));
    expect(ran.failed).toBeUndefined();
    const result = await saveLastTryExample(tic.id, 0);
    expect(result).toMatchObject({ ok: false });
    expect((result as { reason: string }).reason).toMatch(/up to 10 examples/);
  });
});

import { versionText } from '../tools/agents';

describe('a version is its whole definition', () => {
  it('a change of tools alone changes the fingerprint; a new name or version number does not', () => {
    const base = blankAgent({ name: 'Same', purpose: 'Test.', instructions: 'Do it.', tools: ['a.read'], examples: [], starts: ['asked'] });
    expect(versionText({ ...base, tools: ['a.read', 'b.read'] })).not.toBe(versionText(base));
    expect(versionText({ ...base, name: 'Renamed', version: 9 })).toBe(versionText(base));
  });
});


/** Compare runs as a job now: wait for the newest Compare job to end, and read it. */
async function comparison(ticId: string): Promise<Job> {
  const job = (await listJobs(ticId)).filter((item) => item.name.startsWith('Compare ')).at(-1) as Job;
  await waitForJobEnd(job.id);
  return (await listJobs(ticId)).find((item) => item.id === job.id) as Job;
}

describe('Compare runs two versions of an agent', () => {
  let folder = '';
  beforeAll(async () => { folder = await mkdtemp(path.join(os.tmpdir(), 'evals-cmp-')); process.env.CODOPTIC_STATE_DIR = folder; });
  afterAll(async () => { delete process.env.CODOPTIC_STATE_DIR; await rm(folder, { recursive: true, force: true }); });

  /** An agent now, with an earlier version kept in history. */
  async function twoVersions(name: string, earlier: string, now: string, examples = [{ input: 'Week 1', expected: 'Numbers' }]) {
    const tic = await saveTic({ name, colour: 'teal', about: 'Test.' });
    const base = blankAgent({ name, purpose: 'Test.', instructions: now, tools: [], examples, starts: ['asked'] });
    await keepVersion(tic.id, { ...base, instructions: earlier, version: 1 });
    const { name: _name, ...spec } = base;
    await putAgent(tic.id, { ...spec, paused: true });
    return tic;
  }

  it('a clean change is better, and the version names are shown with their fingerprints', async () => {
    const tic = await twoVersions('Better', 'OLD: say nothing', 'NEW: send the numbers');
    const prompts: string[] = [];
    const tools = agentTools({
      ask: async (prompt) => { prompts.push(prompt); return prompt.includes('Result: Numbers') ? '{"passed": true}' : '{"passed": false}'; },
      connected: () => [],
      runExample: async (instruction) => (instruction.includes('NEW') ? 'Numbers' : 'nothing'),
    });
    await named(tools, 'compare_agent').run({ runs: 5 }, ctx(tic.id));
    const outcome = await comparison(tic.id);
    expect(outcome.state).toBe('done');
    expect(outcome.summary).toMatch(/Better: \d+ of \d+ runs passed, \d+ of \d+ before\./);
    // An unproven change still says which way it went: never “same or unclear”.
    expect(outcome.summary).not.toMatch(/same or unclear/);
    expect(outcome.summary).toMatch(/Versions: earlier [0-9a-f]{12}, now [0-9a-f]{12}/);
    expect(outcome.summary).toMatch(/Nothing was sent or changed/);
    // The judge is asked blind: its prompt carries the expected result and the answer, never a version name.
    expect(prompts.length).toBeGreaterThan(0);
    for (const prompt of prompts) expect(prompt).not.toMatch(/OLD|NEW|earlier|version/i);
  });

  it('an outage is "not run", not a worse agent', async () => {
    const tic = await twoVersions('Down', 'OLD', 'NEW');
    const down = Object.assign(new Error('Service unavailable'), { status: 503 });
    const tools = agentTools({ ask: async () => '{"passed": true}', connected: () => [], runExample: async () => { throw down; } });
    await named(tools, 'compare_agent').run({ runs: 3 }, ctx(tic.id));
    const outcome = await comparison(tic.id);
    expect(outcome.summary).toMatch(/Not run: no model answered/);
    expect(outcome.summary).not.toMatch(/Worse/);
  });

  it('two identical versions say "same text"', async () => {
    const tic = await twoVersions('Same', 'SAME', 'SAME');
    const tools = agentTools({ ask: async () => '{"passed": true}', connected: () => [], runExample: async () => 'x' });
    await named(tools, 'compare_agent').run({ runs: 3 }, ctx(tic.id));
    const outcome = await comparison(tic.id);
    expect(outcome.summary).toMatch(/Same text/);
  });

  it('with no earlier version it says so, and runs nothing', async () => {
    const tic = await saveTic({ name: 'Fresh', colour: 'teal', about: 'Test.' });
    const base = blankAgent({ name: 'Fresh', purpose: 'Test.', instructions: 'Now', tools: [], examples: [{ input: 'a', expected: 'b' }], starts: ['asked'] });
    const { name: _n, ...spec } = base;
    await putAgent(tic.id, { ...spec, paused: true });
    let called = false;
    const tools = agentTools({ ask: async () => '{}', connected: () => [], runExample: async () => { called = true; return ''; } });
    const outcome = await named(tools, 'compare_agent').run({}, ctx(tic.id));
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toMatch(/no earlier version/);
    expect(called).toBe(false);
  });

  it('a Stop in Jobs before the first run ends the comparison as stopped, and it counts as no run', async () => {
    const tic = await twoVersions('Stopped', 'OLD', 'NEW', [{ input: 'a', expected: 'b' }, { input: 'c', expected: 'd' }]);
    let calls = 0;
    const tools = agentTools({ ask: async () => '{"passed": true}', connected: () => [], runExample: async () => { calls += 1; await new Promise((resolve) => setTimeout(resolve, 50)); return 'x'; } });
    await named(tools, 'compare_agent').run({ runs: 2 }, ctx(tic.id));
    const started = (await listJobs(tic.id)).filter((item) => item.name.startsWith('Compare ')).at(-1) as Job;
    await stopJob(tic.id, started.id);
    const outcome = await comparison(tic.id);
    expect(outcome.state).toBe('stopped');
    expect(calls).toBeLessThanOrEqual(1);
  });

  it('identical versions make no model run', async () => {
    const tic = await twoVersions('Tools', 'SAME', 'SAME');
    let calls = 0;
    const tools = agentTools({ ask: async () => '{"passed": true}', connected: () => [], runExample: async () => { calls += 1; return 'x'; } });
    await named(tools, 'compare_agent').run({ runs: 5 }, ctx(tic.id));
    const outcome = await comparison(tic.id);
    expect(outcome.summary).toMatch(/Same text/);
    expect(calls).toBe(0);
  });

  it('a third look is refused, and "more" adds to the runs already kept', async () => {
    const tic = await twoVersions('Looks', 'OLD', 'NEW');
    const tools = agentTools({ ask: async (p) => (p.includes('Result: Numbers') ? '{"passed": true}' : '{"passed": false}'), connected: () => [], runExample: async (i) => (i.includes('NEW') ? 'Numbers' : 'nothing') });
    await named(tools, 'compare_agent').run({ runs: 3 }, ctx(tic.id));
    const first = await comparison(tic.id);
    expect(first.summary).toMatch(/look 1/);
    await named(tools, 'compare_agent').run({ more: true, runs: 3 }, ctx(tic.id));
    const second = await comparison(tic.id);
    expect(second.summary).toMatch(/look 2/);
    // A third look is refused at once, in the chat, with no job started (coordinator's decision, 1 January 2027).
    const jobsBefore = (await listJobs(tic.id)).length;
    const third = await named(tools, 'compare_agent').run({ more: true, runs: 3 }, ctx(tic.id));
    expect(third.failed).toBe(true);
    expect(third.text).toMatch(/2 looks/);
    expect((await listJobs(tic.id)).length).toBe(jobsBefore);
  });

  it('a judge outage is retried, not dropped: no unjudged result is kept for it', async () => {
    const tic = await twoVersions('JudgeDown', 'OLD', 'NEW');
    const down = Object.assign(new Error('Service unavailable'), { status: 503 });
    const tools = agentTools({ ask: async () => { throw down; }, connected: () => [], runExample: async () => 'Numbers' });
    await named(tools, 'compare_agent').run({ runs: 2 }, ctx(tic.id));
    const outcome = await comparison(tic.id);
    expect(outcome.summary).toMatch(/Not run: no model answered/);
  });

  it('a run that errors with no outage counts as a fail, with its reason', async () => {
    const tic = await twoVersions('Errors', 'OLD', 'NEW');
    const tools = agentTools({ ask: async () => '{"passed": true}', connected: () => [], runExample: async (instruction) => { if (instruction.includes('NEW')) throw new Error('copy could not be made'); return 'Numbers'; } });
    await named(tools, 'compare_agent').run({ runs: 5 }, ctx(tic.id));
    const outcome = await comparison(tic.id);
    expect(outcome.state).toBe('done');
    expect(outcome.summary).toMatch(/Worse: /);
  });

  it('Compare returns at once and its runs go on in Jobs, so a slow model does not hold the chat', async () => {
    const tic = await twoVersions('Slow', 'OLD', 'NEW', [{ input: 'a', expected: 'b' }, { input: 'c', expected: 'd' }]);
    const tools = agentTools({ ask: async () => '{"passed": true}', connected: () => [], runExample: async () => { await new Promise((resolve) => setTimeout(resolve, 200)); return 'x'; } });
    const began = Date.now();
    const reply = await named(tools, 'compare_agent').run({ runs: 2 }, ctx(tic.id));
    expect(Date.now() - began).toBeLessThan(150);
    expect(reply.text).toMatch(/It runs in Jobs/);
    const midway = (await listJobs(tic.id)).filter((item) => item.name.startsWith('Compare ')).at(-1) as Job;
    expect(midway.state).toBe('running');
    const ended = await comparison(tic.id);
    expect(ended.state).toBe('done');
    expect(ended.summary).toMatch(/Slow: earlier version against now/);
  });
});
