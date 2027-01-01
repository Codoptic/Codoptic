/** A finished or stopped Compare is said in the chat it was asked in (and its channel), marked private when the chat is. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { agentTools } from '../tools/agents';
import { blankAgent } from '../agents/agentFile';
import { putAgent } from '../agents/agentRoutine';
import { keepVersion } from '../agents/agentStore';
import { registerChannelSender } from '../channelReplies';
import { factsOf } from '../context';
import { readThread, listTics, saveTic } from '../store';
import { listJobs, stopJob, waitForJobEnd, type Job } from '../jobs';
import { answerJobWords, jobWords } from '../jobWords';
import type { TicTool, ToolContext } from '../tool';
import type { ReplyTo } from '../types';

const named = (tools: TicTool[], name: string) => tools.find((tool) => tool.spec.name === name) as TicTool;
const ctx = (ticId: string, extra: Partial<ToolContext> = {}) => ({ ticId, via: 'mac', ...extra }) as ToolContext;

async function twoVersions(name: string) {
  const tic = await saveTic({ name, colour: 'teal', about: 'Test.' });
  const base = blankAgent({ name, purpose: 'Test.', instructions: 'NEW: send the numbers', tools: [], examples: [{ input: 'Week 1', expected: 'Numbers' }], starts: ['asked'] });
  await keepVersion(tic.id, { ...base, instructions: 'OLD: say nothing', version: 1 });
  const { name: _name, ...spec } = base;
  await putAgent(tic.id, { ...spec, paused: true });
  return tic;
}

async function lastJob(ticId: string): Promise<Job> {
  const job = (await listJobs(ticId)).filter((item) => item.name.startsWith('Compare ')).at(-1);
  if (!job) throw new Error('no comparison job');
  await waitForJobEnd(job.id);
  return (await listJobs(ticId)).find((item) => item.id === job.id) as Job;
}

describe('a Compare result reaches the chat and its channel', () => {
  let folder = '';
  beforeAll(async () => { folder = await mkdtemp(path.join(os.tmpdir(), 'compare-chat-')); process.env.CODOPTIC_STATE_DIR = folder; });
  afterAll(async () => { delete process.env.CODOPTIC_STATE_DIR; await rm(folder, { recursive: true, force: true }); });

  it('the result is added to the conversation once, and sent to the channel the request came from', async () => {
    const tic = await twoVersions('Posted');
    const sent: Array<{ target: string; text: string }> = [];
    registerChannelSender('telegram', tic.id, async (target, text) => { sent.push({ target, text }); });
    const replyTo: ReplyTo = { channel: 'telegram', target: 'chat-1' };
    const tools = agentTools({
      ask: async (prompt) => (prompt.includes('Result: Numbers') ? '{"passed": true}' : '{"passed": false}'),
      connected: () => [],
      runExample: async (instruction) => (instruction.includes('NEW') ? 'Numbers' : 'nothing'),
    });
    await named(tools, 'compare_agent').run({ runs: 2 }, ctx(tic.id, { replyTo }));
    const job = await lastJob(tic.id);
    expect(job.state).toBe('done');
    const posted = (await readThread(tic.id)).filter((entry) => entry.role === 'tic' && entry.text.includes('earlier version against now'));
    expect(posted).toHaveLength(1);
    expect(sent.filter((item) => item.text.includes('earlier version against now'))).toHaveLength(1);
    expect(sent[0]?.target).toBe('chat-1');
  });

  it('a comparison of a private chat is marked private in the chat, runs local, and the next turn reads the chat as private', async () => {
    const tic = await twoVersions('Private');
    const asks: boolean[] = [];
    const tools = agentTools({
      ask: async (_prompt, context) => { asks.push(context.private); return '{"passed": true}'; },
      connected: () => [],
      runExample: async () => 'Numbers',
    });
    await named(tools, 'compare_agent').run({ runs: 2 }, ctx(tic.id, { private: true }));
    const job = await lastJob(tic.id);
    expect(job.local).toBe(true);
    const thread = await readThread(tic.id);
    const posted = thread.filter((entry) => entry.role === 'tic' && entry.text.includes('earlier version against now'));
    expect(posted).toHaveLength(1);
    expect(posted[0]?.private).toBe(true);
    expect(factsOf(thread).private).toBe(true);
    expect(asks.length).toBeGreaterThan(0);
    expect(asks.every((isPrivate) => isPrivate === true)).toBe(true);
  });

  it('Stop keeps the runs that finished and says how many, with the rates so far', async () => {
    const tic = await twoVersions('Stopped');
    let calls = 0;
    const tools = agentTools({
      ask: async () => '{"passed": true}',
      connected: () => [],
      runExample: async (instruction) => {
        calls += 1;
        if (calls > 4) await new Promise((resolve) => setTimeout(resolve, 300));
        return instruction.includes('NEW') ? 'Numbers' : 'nothing';
      },
    });
    await named(tools, 'compare_agent').run({ runs: 5 }, ctx(tic.id));
    const job = (await listJobs(tic.id)).filter((item) => item.name.startsWith('Compare ')).at(-1)!;
    await vi.waitFor(async () => expect((await listJobs(tic.id)).find((item) => item.id === job.id)?.progress).toMatch(/runs done/), { timeout: 10_000 });
    await stopJob(tic.id, job.id);
    const ended = await lastJob(tic.id);
    expect(ended.state).toBe('stopped');
    expect(ended.summary).toMatch(/Stopped: \d+ of \d+ runs finished/);
    expect(ended.summary).toMatch(/Earlier .*now/s);
    const posted = (await readThread(tic.id)).filter((entry) => entry.role === 'tic' && /Stopped: \d+ of \d+ runs finished/.test(entry.text));
    expect(posted).toHaveLength(1);
  }, 30_000);

  it('a third look is refused at once in the chat, with no job started', async () => {
    const tic = await twoVersions('Third');
    const tools = agentTools({ ask: async () => '{"passed": true}', connected: () => [], runExample: async () => 'Numbers' });
    await named(tools, 'compare_agent').run({ runs: 1 }, ctx(tic.id));
    await lastJob(tic.id);
    await named(tools, 'compare_agent').run({ runs: 1, more: true }, ctx(tic.id));
    await lastJob(tic.id);
    const before = (await listJobs(tic.id)).length;
    const refused = await named(tools, 'compare_agent').run({ runs: 1, more: true }, ctx(tic.id));
    expect(refused.failed).toBe(true);
    expect(refused.text).toMatch(/looks/);
    expect((await listJobs(tic.id)).length).toBe(before);
    expect((await listTics()).some((item) => item.id === tic.id)).toBe(true);
  });
  it('a private agent runs its examples on the local model, even from an ordinary chat, and its judge is private too', async () => {
    const tic = await twoVersions('OnMac');
    const current = (await listTics()).find((item) => item.id === tic.id)!;
    await putAgent(tic.id, { ...current.agent!, paused: true, privateOnMac: true });
    const runsPrivate: boolean[] = [];
    const askPrivate: boolean[] = [];
    const tools = agentTools({
      ask: async (_prompt, context) => { askPrivate.push(context.private); return '{"passed": true}'; },
      connected: () => [],
      runExample: async (_instruction, _tools, isPrivate) => { runsPrivate.push(isPrivate); return 'Numbers'; },
    });
    await named(tools, 'compare_agent').run({ runs: 1 }, ctx(tic.id));
    await lastJob(tic.id);
    expect(runsPrivate.length).toBeGreaterThan(0);
    expect(runsPrivate.every(Boolean)).toBe(true);
    expect(askPrivate.every(Boolean)).toBe(true);
  });
  it('"stop the compare job" in the chat stops it while it runs, and the chat gets what finished', async () => {
    const tic = await twoVersions('Words');
    let calls = 0;
    const tools = agentTools({
      ask: async () => '{"passed": true}',
      connected: () => [],
      runExample: async (instruction) => {
        calls += 1;
        if (calls > 2) await new Promise((resolve) => setTimeout(resolve, 300));
        return instruction.includes('NEW') ? 'Numbers' : 'nothing';
      },
    });
    await named(tools, 'compare_agent').run({ runs: 5 }, ctx(tic.id));
    const job = (await listJobs(tic.id)).filter((item) => item.name.startsWith('Compare ')).at(-1)!;
    await vi.waitFor(async () => expect((await listJobs(tic.id)).find((item) => item.id === job.id)?.progress).toMatch(/runs done/), { timeout: 10_000 });
    const answer = await answerJobWords(tic.id, jobWords('stop the compare words job')!);
    expect(answer).toMatch(/^Stopped /);
    await waitForJobEnd(job.id);
    const ended = (await listJobs(tic.id)).find((item) => item.id === job.id)!;
    expect(ended.state).toBe('stopped');
    expect((await readThread(tic.id)).some((entry) => entry.role === 'tic' && /Stopped: \d+ of \d+ runs finished/.test(entry.text))).toBe(true);
  }, 30_000);
});
