import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentTools } from '../tools/agents';
import { decide, type Action } from '../policy';
import { grantCheckFor, runCountingSend } from '../agents/grantRun';
import { loadGrants } from '../agents/grants';
import { listTics } from '../store';
import type { TicTool, ToolContext } from '../tool';

const ctx = { ticId: 'x', via: 'mac' } as ToolContext;
const clean = { private: false, untrusted: false };
const DRAFT = {
  name: 'Weekly numbers',
  purpose: 'Sends the weekly numbers to two people.',
  instructions: 'Gather the weekly numbers from the sheet and email them to Sam and Ali.',
  tools: ['gmail_send'],
  starts: ['weekly 09:00'],
  sends_to: ['sam@example.com', 'ali@example.com'],
  sends_per_day: 2,
  examples: [{ input: 'Week 12 numbers ready', expected: 'Numbers sent to Sam and Ali' }],
  questions: ['Which sheet?'],
};

/** A fake model: answers by what it is asked. */
const ask = async (prompt: string) => {
  if (prompt.includes('Draft an agent')) return JSON.stringify(DRAFT);
  if (prompt.includes('Change the agent')) return JSON.stringify({ ...DRAFT, starts: ['weekly 10:00'] });
  if (prompt.includes('Follow these instructions')) return 'Numbers sent to Sam and Ali.';
  if (prompt.includes('Does the result meet')) return '{"passed": true, "why": "The result says the numbers went to Sam and Ali."}';
  return 'unknown';
};

const named = (tools: TicTool[], name: string) => tools.find((tool) => tool.spec.name === name) as TicTool;

describe('an agent made, tried, changed and agreed in chat', () => {
  let folder = '';
  let tools: TicTool[] = [];
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-chat-'));
    process.env.CODOPTIC_STATE_DIR = folder;
    tools = agentTools({ ask: (prompt) => ask(prompt), connected: () => ['gmail_send'] });
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('makes the agent saved and paused, with nothing sent', async () => {
    const made = await named(tools, 'make_agent').run({ sentence: 'make me an agent that sends the weekly numbers to these two people' }, ctx);
    expect(made.failed).toBeUndefined();
    expect(made.text).toMatch(/Saved and paused/);
    expect(made.text).toMatch(/Which sheet/);
    const tic = (await listTics()).find((item) => item.name === 'Weekly numbers');
    expect(tic?.agent).toMatchObject({ paused: true, sendsTo: ['sam@example.com', 'ali@example.com'], limits: { sendsPerDay: 2 } });
  });

  it('tries it on its examples and says nothing was sent or changed', async () => {
    const tried = await named(tools, 'try_agent').run({ name: 'Weekly numbers' }, ctx);
    expect(tried.text).toMatch(/1 of 1 examples met\. Nothing was sent or changed/);
  });

  it('changes it in words and keeps the earlier version', async () => {
    const changed = await named(tools, 'change_agent').run({ name: 'Weekly numbers', change: 'make it weekly at ten' }, ctx);
    expect(changed.failed).toBeUndefined();
    const tic = (await listTics()).find((item) => item.name === 'Weekly numbers');
    expect(tic?.agent?.starts).toEqual(['weekly 10:00']);
  });

  it('agreeing always asks, as a once-only share that no standing rule can cover', async () => {
    const agree = named(tools, 'agree_agent');
    const input = { name: 'Weekly numbers', people: ['sam@example.com', 'ali@example.com'], daily: 2, days: 30 };
    const card = agree.describe(input);
    expect(card).toMatchObject({ kind: 'share', once: true });
    expect(card.preview).toMatch(/sam@example\.com, ali@example\.com/);
    expect(card.preview).toMatch(/up to 2 a day/);
    const action: Action = { tool: 'agree_agent', kind: 'share', input, target: 'sam@example.com', once: true };
    const standing = [{ tool: 'agree_agent', target: 'sam@example.com', createdAt: 0 }];
    expect(decide(action, clean, standing, []).verdict).toBe('ask');
    expect(decide(action, clean, [], [{ id: 'p', createdAt: 0, scope: { kind: 'share' }, effect: 'allow' }]).verdict).toBe('ask');
  });

  it('after the yes, a counted send goes to the agreed people, and a third person asks', async () => {
    const outcome = await named(tools, 'agree_agent').run({ name: 'Weekly numbers', people: ['sam@example.com', 'ali@example.com'], daily: 2, days: 30 }, ctx);
    expect(outcome.failed).toBeUndefined();
    const tic = (await listTics()).find((item) => item.name === 'Weekly numbers')!;
    expect(tic.agent?.paused).toBe(false);
    expect((await loadGrants(tic.id)).at(-1)?.recipients).toEqual(['sam@example.com', 'ali@example.com']);

    const sent = await runCountingSend(tic.id, { tool: 'gmail_send', kind: 'send' }, { to: ['sam@example.com'], subject: 'Week 12', body: 'Numbers' }, clean, 'routine', async () => ({ text: 'sent' }));
    expect(sent.failed).toBeUndefined();

    const thirdInput = { to: ['chris@example.com'], subject: 'Week 12', body: 'Numbers' };
    const check = await grantCheckFor(tic.id, { tool: 'gmail_send', kind: 'send' }, thirdInput, clean, 'routine');
    const verdict = decide({ tool: 'gmail_send', kind: 'send', input: thirdInput, target: 'chris@example.com' }, clean, [], [], check.check);
    expect(verdict.verdict).toBe('ask');
  });

  it('refuses to agree to a person the agent never named', async () => {
    const refused = await named(tools, 'agree_agent').run({ name: 'Weekly numbers', people: ['stranger@example.net'], daily: 1, days: 30 }, ctx);
    expect(refused).toMatchObject({ failed: true });
  });

  it('shows no yes card for an agreement with nobody named, and refuses it', async () => {
    const agree = named(tools, 'agree_agent');
    const card = agree.describe({ name: 'Weekly numbers', people: [], daily: 1, days: 30 });
    expect(card.kind).not.toBe('share');
    const refused = await agree.run({ name: 'Weekly numbers', people: [], daily: 1, days: 30 }, ctx);
    expect(refused).toMatchObject({ failed: true });
  });
});
