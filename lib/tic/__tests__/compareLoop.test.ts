/**
 * A comparison started from a real chat turn, with a slow scripted model: the chat answers while it runs, a reminder that falls due
 * arrives meanwhile, "stop" stops it, and the turn after a private comparison is private.
 */
import { describe, expect, it } from 'vitest';
import { agentTools, type AgentToolDeps } from '../tools/agents';
import { blankAgent } from '../agents/agentFile';
import { putAgent } from '../agents/agentRoutine';
import { keepVersion } from '../agents/agentStore';
import { answerJobWords, jobWords } from '../jobWords';
import { runTic } from '../loop';
import { appendEntry, readThread, saveTic } from '../store';
import { listJobs, waitForJobEnd, type Job } from '../jobs';
import { call, clock, scripted, standardTools, turn, useStateDir } from './adversary-harness';
import type { TicTool } from '../tool';

useStateDir();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A model that takes a while for each reply, as a model on this Mac does. */
const slowly = (model: ReturnType<typeof scripted>['model'], ms: number) => async (...args: Parameters<typeof model>) => { await sleep(ms); return model(...args); };
const compareJobs = async (ticId: string) => (await listJobs(ticId)).filter((job) => job.kind === 'compare');

async function agentWithEarlier(name: string) {
  const tic = await saveTic({ name, colour: 'teal', about: 'Test.' });
  const base = blankAgent({ name, purpose: 'Test.', instructions: 'NEW: send the numbers', tools: [], examples: [{ input: 'Week 1', expected: 'Numbers' }, { input: 'Week 2', expected: 'Numbers' }], starts: ['asked'] });
  await keepVersion(tic.id, { ...base, instructions: 'OLD: say nothing', version: 1 });
  const { name: _name, ...spec } = base;
  await putAgent(tic.id, { ...spec, paused: true });
  return tic;
}

describe('a comparison in a real chat turn', () => {
  let slowRuns = 0;
  const privateRuns: boolean[] = [];
  const delay = { ms: 120 };
  const runExample = async (instruction: string, _tools: TicTool[], isPrivate: boolean) => {
    privateRuns.push(isPrivate);
    slowRuns += 1;
    await sleep(delay.ms);
    return instruction.includes('NEW') ? 'Numbers' : 'nothing';
  };
  const deps: AgentToolDeps = { ask: async () => '{"passed": true}', connected: () => [], allTools: () => [], runExample };
  const compareTool = () => agentTools(deps).find((tool) => tool.spec.name === 'compare_agent')!;
  const t = clock();
  const toolsWith = () => [...standardTools([], [compareTool()])];

  it('the chat answers while the comparison runs, a reminder arrives during it, and "stop" stops it', async () => {
    const tic = await agentWithEarlier('Loop');
    const { model } = scripted([turn('', [call('c1', 'compare_agent', { name: 'Loop', runs: 4 })]), turn('Comparing in Jobs.')]);
    await runTic(tic.id, { text: 'Compare Loop', via: 'phone' }, { tools: toolsWith(), model: slowly(model, 50), now: t.now });
    // The turn is back while the comparison is still running.
    const running = (await compareJobs(tic.id)).at(-1)!;
    expect(running.state).toBe('running');

    // A reminder falls due during the comparison and lands in the chat, as the routine runner writes it.
    await appendEntry(tic.id, { role: 'tic', text: 'Reminder: call the accountant', via: 'routine' });

    // Meanwhile the chat answers a question about it, from a model turn.
    const chat = scripted([turn('About halfway.')]);
    await runTic(tic.id, { text: 'how far along is it?', via: 'phone' }, { tools: toolsWith(), model: slowly(chat.model, 50), now: t.now });
    expect((await compareJobs(tic.id)).find((job) => job.id === running.id)!.state).toBe('running');

    // "stop" in the chat stops the comparison, and the chat gets what finished.
    const answer = await answerJobWords(tic.id, jobWords('stop the compare loop job')!);
    expect(answer).toMatch(/^Stopped /);
    await waitForJobEnd(running.id);
    const ended = (await compareJobs(tic.id)).find((job) => job.id === running.id) as Job;
    expect(ended.state).toBe('stopped');
    expect((await readThread(tic.id)).some((entry) => entry.text.includes('Reminder: call the accountant'))).toBe(true);
    expect((await readThread(tic.id)).some((entry) => entry.role === 'tic' && /Stopped: \d+ of \d+ runs finished/.test(entry.text))).toBe(true);
  }, 60_000);

  it('the turn after a private comparison goes to the model as private, and the comparison ran on the private route', async () => {
    const tic = await agentWithEarlier('Private loop');
    // A private message earlier in the chat makes the conversation private.
    await appendEntry(tic.id, { role: 'you', text: 'My tax number is on the form.', via: 'phone', private: true });
    privateRuns.length = 0;
    const { model } = scripted([turn('', [call('c2', 'compare_agent', { name: 'Private loop', runs: 1 })]), turn('Comparing in Jobs.')]);
    await runTic(tic.id, { text: 'Compare Private loop', via: 'phone' }, { tools: toolsWith(), model: slowly(model, 10), now: t.now });
    const job = (await compareJobs(tic.id)).at(-1)!;
    await waitForJobEnd(job.id);
    expect(job.local).toBe(true);
    expect(privateRuns.length).toBeGreaterThan(0);
    expect(privateRuns.every(Boolean)).toBe(true);

    const next = scripted([turn('Here is the result.')]);
    await runTic(tic.id, { text: 'and what did it say?', via: 'phone' }, { tools: toolsWith(), model: next.model, now: t.now });
    expect(next.seen[0]!.facts.private).toBe(true);
  }, 60_000);
});

