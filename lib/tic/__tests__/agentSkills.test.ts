/** An agent's saved how-tos: installed ones are followed, missing ones are shown as missing, and outside ones are marked. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blankAgent, type AgentSpec } from '../agents/agentFile';
import { resolveAgentSkills, withSkills } from '../agents/agentSkills';
import { keepSkill, stashDraft } from '../skills';
import { putAgent } from '../agents/agentRoutine';
import { saveTic } from '../store';

const spec = (over: Partial<AgentSpec> = {}): AgentSpec => {
  const { name: _n, ...rest } = blankAgent({ name: 'Totals', purpose: 'Adds up invoices.', instructions: 'Add up each invoice.', tools: [], starts: ['asked'] });
  return { ...rest, ...over };
};

describe('an agent follows the saved how-tos it names', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-skills-'));
    process.env.CODOPTIC_STATE_DIR = folder;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('an installed skill is added to the run; a skill that is not installed is shown as missing', async () => {
    const tic = await saveTic({ name: 'Skills A', colour: 'blue', about: '' });
    const draft = stashDraft(tic.id, { name: 'Invoice totals', when: 'an invoice arrives', steps: '1. Open the invoice.\n2. Add the total.' }, { outside: false, private: false });
    await keepSkill(tic.id, draft, { name: 'Invoice totals', when: 'an invoice arrives', steps: '1. Open the invoice.\n2. Add the total.' });
    await putAgent(tic.id, { ...spec({ skills: ['Invoice totals', 'Not saved yet'] }), paused: false });
    const resolved = await resolveAgentSkills(tic.id, { skills: ['Invoice totals', 'Not saved yet'] });
    expect(resolved.views).toEqual([{ name: 'Invoice totals', installed: true }, { name: 'Not saved yet', installed: false }]);
    const words = await withSkills(tic.id, 'Add up the invoices.');
    expect(words).toMatch(/Saved how-tos this agent may follow/);
    expect(words).toMatch(/Invoice totals: use when an invoice arrives/);
    expect(words).toMatch(/2\. Add the total\./);
    expect(words).not.toMatch(/Not saved yet/);
  });

  it('a Tic whose agent names no skill is unchanged', async () => {
    const tic = await saveTic({ name: 'Skills B', colour: 'blue', about: '', agent: { ...spec(), paused: false } });
    expect(await withSkills(tic.id, 'Hello.')).toBe('Hello.');
  });

  it('a skill drafted from outside words is marked as outside content in the run', async () => {
    const tic = await saveTic({ name: 'Skills C', colour: 'blue', about: '' });
    const draft = stashDraft(tic.id, { name: 'From a web page', when: 'a page changes', steps: '1. Read the page.' }, { outside: true, private: false });
    await keepSkill(tic.id, draft, { name: 'From a web page', when: 'a page changes', steps: '1. Read the page.' });
    await putAgent(tic.id, { ...spec({ skills: ['From a web page'] }), paused: false });
    expect(await withSkills(tic.id, 'Go.')).toMatch(/drafted from words written by someone else/);
  });
});
