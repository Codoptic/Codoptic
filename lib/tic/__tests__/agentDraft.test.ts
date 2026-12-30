import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeAgent } from '../agents/shareAgent';
import { draftAgent, reviseAgent, templateDraft, type ModelCall } from '../agents/draft';
import { agentHistory, listAgents, saveAgent } from '../agents/agentStore';

const CONNECTED = ['mail.read'];
const answer = (value: unknown) => JSON.stringify(value);

const invoices = {
  name: 'Invoice totals',
  purpose: 'Reads new invoices each morning and puts the totals in a sheet.',
  instructions: 'Find invoices received since yesterday. Add each total to the sheet.',
  tools: ['mail.read', 'sheets.write'],
  starts: ['weekdays 09:00'],
  sends_to: [],
  sends_per_day: 0,
  examples: [{ input: 'Two invoices', expected: 'Two rows added' }],
  questions: ['Which sheet?', 'Should it include paid ones?', 'A third question that is dropped'],
};

const fakeModel = (reply: string): ModelCall => async () => reply;

describe('making an agent by talking', () => {
  it('turns a sentence into a draft, shows what is not connected yet, and asks at most two questions', async () => {
    const draft = await draftAgent('I want something that reads new invoices in my mail each morning', CONNECTED, fakeModel(answer(invoices)));
    expect(draft.source).toBe('model');
    expect(draft.agent.name).toBe('Invoice totals');
    expect(draft.questions).toHaveLength(2);
    expect(describeAgent(draft.agent, CONNECTED).cannotYet).toEqual(['Sheets write is not connected yet']);
  });

  it('gives a plain draft when the model answer breaks a rule, and never adds powers the answer did not clearly ask for', async () => {
    const broken = draftAgent('send invoices to everyone', CONNECTED, fakeModel('not json at all'));
    expect((await broken).source).toBe('template');
    expect((await broken).agent.sendsTo).toEqual([]);
    expect((await broken).agent.limits.sendsPerDay).toBe(0);
  });

  it('gives the plain draft when the model call itself fails', async () => {
    const failing: ModelCall = async () => { throw new Error('offline'); };
    expect((await draftAgent('file my receipts', CONNECTED, failing)).source).toBe('template');
  });

  it('drops a recipient that is not an address and keeps only valid starts', async () => {
    const draft = await draftAgent('x', CONNECTED, fakeModel(answer({ ...invoices, sends_to: ['not an address', 'sam@example.com'], starts: ['every minute', 'daily 08:00'] })));
    expect(draft.agent.sendsTo).toEqual(['sam@example.com']);
    expect(draft.agent.starts).toEqual(['daily 08:00']);
    expect(draft.agent.limits.sendsPerDay).toBeGreaterThanOrEqual(1);
  });

  it('makes a change such as "make it weekly", keeps the earlier version, and leaves the agent alone when the change fails', async () => {
    const base = (await draftAgent('x', CONNECTED, fakeModel(answer(invoices)))).agent;
    base.version = 3;
    const changed = await reviseAgent(base, 'make it weekly', CONNECTED, fakeModel(answer({ ...invoices, starts: ['weekly 09:00'] })));
    expect('agent' in changed && changed.agent.starts).toEqual(['weekly 09:00']);
    expect('agent' in changed && changed.agent.version).toBe(4);
    expect('previous' in changed && changed.previous.version).toBe(3);
    const failed = await reviseAgent(base, 'make it weekly', CONNECTED, fakeModel('nope'));
    expect(failed).toEqual({ error: expect.stringContaining('unchanged') });
  });

  it('template draft carries only the sentence', () => {
    const draft = templateDraft('Check the price of my bike every day');
    expect(draft.agent.tools).toEqual([]);
    expect(draft.agent.purpose).toBe('Check the price of my bike every day');
  });
});

describe('saved agents keep earlier versions', () => {
  let state = '';
  beforeAll(async () => {
    state = await mkdtemp(path.join(os.tmpdir(), 'agent-store-'));
    process.env.CODOPTIC_STATE_DIR = state;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(state, { recursive: true, force: true });
  });

  it('saves, keeps the old version when saved over, and skips a file that does not read back', async () => {
    const draft = (await draftAgent('x', CONNECTED, fakeModel(answer(invoices)))).agent;
    await saveAgent('tic-one', draft);
    await saveAgent('tic-one', { ...draft, version: 2, starts: ['weekly 09:00'] });
    expect(await agentHistory('tic-one', draft.name)).toEqual([expect.stringMatching(/invoice-totals\.v1\.md$/)]);
    const listed = await listAgents('tic-one');
    expect(listed).toHaveLength(1);
    expect(listed[0]?.starts).toEqual(['weekly 09:00']);
    await mkdir(path.join(state, 'tic', 'tic-one', 'agents'), { recursive: true });
    await writeFile(path.join(state, 'tic', 'tic-one', 'agents', 'broken.md'), 'not an agent');
    expect(await listAgents('tic-one')).toHaveLength(1);
  });
});
