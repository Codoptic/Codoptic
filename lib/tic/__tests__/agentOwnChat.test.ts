/** In an agent's own chat, the agent is named by the chat itself: a small model need not repeat its name to try or change it. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentTools } from '../tools/agents';
import { blankAgent } from '../agents/agentFile';
import { putAgent } from '../agents/agentRoutine';
import { listTics, saveTic } from '../store';
import { systemPrompt } from '../context';
import type { TicTool, ToolContext } from '../tool';

const yes = async (prompt: string) => (prompt.includes('Does the result meet') ? '{"passed": true, "why": "Met."}' : 'Numbers sent to Sam.');
const named = (tools: TicTool[], name: string) => tools.find((tool) => tool.spec.name === name) as TicTool;

describe('an agent’s own chat', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-own-'));
    process.env.CODOPTIC_STATE_DIR = folder;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('tries the agent it belongs to when no name is given', async () => {
    const tic = await saveTic({ name: 'Own weekly', colour: 'teal', about: 'Sends the numbers.' });
    const { name: _name, ...spec } = blankAgent({ name: 'Own weekly', purpose: 'Sends the numbers.', instructions: 'Email Sam the numbers.', tools: [], sendsTo: ['sam@example.com'], examples: [{ input: 'Week 12 ready', expected: 'Numbers sent to Sam' }], starts: ['asked'] });
    await putAgent(tic.id, { ...spec, paused: true });
    const tools = agentTools({ ask: yes, connected: () => [], runExample: async () => 'Numbers sent to Sam.' });
    const outcome = await named(tools, 'try_agent').run({}, { ticId: tic.id, via: 'mac' } as ToolContext);
    expect(outcome.failed).toBeUndefined();
    expect(outcome.text).toMatch(/Own weekly: 1 of 1 examples met/);
  });

  it('still tries a named agent from any chat', async () => {
    const tools = agentTools({ ask: yes, connected: () => [], runExample: async () => 'Numbers sent to Sam.' });
    const outcome = await named(tools, 'try_agent').run({ name: 'Own weekly' }, { ticId: 'some-other-chat', via: 'mac' } as ToolContext);
    expect(outcome.text).toMatch(/examples met/);
  });

  it('turns a named agent on from any chat, so a draft’s “Turn on” button works from where it was made', async () => {
    const tic = await saveTic({ name: 'Own start', colour: 'teal', about: 'Starts.' });
    const { name: _name, ...spec } = blankAgent({ name: 'Own start', purpose: 'Starts.', instructions: 'Start.', tools: [], starts: ['daily 08:00'] });
    await putAgent(tic.id, { ...spec, paused: true });
    const tools = agentTools({ ask: yes, connected: () => [] });
    const started = await named(tools, 'start_agent').run({ name: 'Own start' }, { ticId: 'home-chat', via: 'mac' } as ToolContext);
    expect(started.failed).toBeUndefined();
    expect((await listTics()).find((item) => item.id === tic.id)?.agent?.paused).toBe(false);
  });

  it('says so when a chat with no agent is asked to try one with no name', async () => {
    const tools = agentTools({ ask: yes, connected: () => [] });
    const outcome = await named(tools, 'try_agent').run({}, { ticId: 'no-agent-here', via: 'mac' } as ToolContext);
    expect(outcome).toMatchObject({ failed: true, text: 'No agent has that name.' });
  });
});

describe('the words an agent’s chat is given', () => {
  const tic = (agent: boolean) => ({ id: 't', name: 'Own weekly', colour: 'teal', about: 'Sends the numbers.', createdAt: 0, ...(agent ? { agent: { purpose: 'x' } } : {}) }) as never;
  const prompt = (agent: boolean) => systemPrompt({ tic: tic(agent), now: new Date('2027-01-10T09:00:00Z'), memory: [], tasks: [] });

  it('tells the model to try, change or agree an agent with its own tools, and never to claim a run', () => {
    const words = prompt(true);
    expect(words).toMatch(/try_agent/);
    expect(words).toMatch(/change_agent/);
    expect(words).toMatch(/Never say you ran the agent yourself/);
  });

  it('says nothing about agents in a chat that has none', () => {
    expect(prompt(false)).not.toMatch(/try_agent/);
  });
});
