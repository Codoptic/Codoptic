import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentTools, type AgentToolDeps } from '../tools/agents';
import { blankAgent } from '../agents/agentFile';
import { labelOfEnd } from '../agents/agreementEnd';
import { checkGrant, loadGrants, type GrantRequest } from '../agents/grants';
import { grantFingerprint } from '../agents/scope';
import { decide, type Action } from '../policy';
import { saveTic, setTicAgent } from '../store';
import type { TicTool, ToolContext } from '../tool';

const ctx = { ticId: 'x', via: 'mac' } as ToolContext;
const clean = { private: false, untrusted: false };
const SYDNEY = 'Australia/Sydney';
const ask = async () => '{"passed": true, "why": "Met."}';

/** The agent's yes, asked at a fixed instant in a fixed zone, so midnight can be tested exactly. */
function at(instant: string, zone = SYDNEY): AgentToolDeps {
  return { ask, connected: () => ['gmail_send'], now: () => Date.parse(instant), zone: () => zone };
}

const named = (tools: TicTool[], name: string) => tools.find((tool) => tool.spec.name === name) as TicTool;

describe('the yes card, the saved agreement and the send check name one last day', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-date-'));
    process.env.CODOPTIC_STATE_DIR = folder;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('a yes given at 11:59 pm on New Year’s Eve, 30 days on, ends on 30 January 2027 everywhere', async () => {
    const tic = await saveTic({ name: 'Date check', colour: 'teal', about: 'Checks dates.' });
    const { name: _name, ...spec } = blankAgent({ name: 'Date check', purpose: 'Emails Sam.', instructions: 'Email Sam the list.', tools: ['gmail_send'], sendsTo: ['sam@example.com'], limits: { minutes: 10, steps: 20, sendsPerDay: 3 }, starts: ['asked'] });
    await setTicAgent(tic.id, { ...spec, paused: true });
    const tools = agentTools(at('2026-12-31T23:59:30+11:00'));
    const input = { name: 'Date check', people: ['sam@example.com'], daily: 1, days: 30 };

    const card = named(tools, 'agree_agent').describe(input);
    expect(card.preview).toContain('until 30 January 2027');
    expect(card.preview).not.toMatch(/\d{4}-\d{2}-\d{2}/);

    const verdict = decide({ tool: 'agree_agent', kind: 'share', input, target: 'sam@example.com', once: true } as Action, clean);
    const why = verdict.verdict === 'ask' ? verdict.why : '';
    expect(verdict.verdict).toBe('ask');
    expect(why).not.toMatch(/\d{4}|January|until/);

    const done = await named(tools, 'agree_agent').run(input, ctx);
    expect(done.failed).toBeUndefined();
    expect(done.text).toContain('until 30 January 2027');

    const grant = (await loadGrants(tic.id)).at(-1)!;
    expect(labelOfEnd(grant.endsAt, SYDNEY)).toBe('30 January 2027');
    const agent = { name: 'Date check', ...spec } as Parameters<typeof grantFingerprint>[1];
    const fingerprint = await grantFingerprint(tic.id, agent, 'Checks dates.');
    const request = (instant: string): GrantRequest => ({
      agentId: tic.id, fingerprint, channel: 'email', recipients: ['sam@example.com'], now: Date.parse(instant),
      dayKey: '2027-01-30', private: false, untrusted: false, paused: false,
    });
    expect(checkGrant(grant, request('2027-01-30T23:59:59+11:00')).covers).toBe(true);
    expect(checkGrant(grant, request('2027-01-31T00:00:00+11:00')).covers).toBe(false);
  });

  it('an end asked as a date gives the same instant as the days that reach it', async () => {
    const tools = agentTools(at('2026-12-31T23:59:30+11:00'));
    const byDate = await named(tools, 'agree_agent').describe({ name: 'Date check', people: ['sam@example.com'], daily: 1, until: '2027-01-30' });
    expect(byDate.preview).toContain('until 30 January 2027');
  });
});
