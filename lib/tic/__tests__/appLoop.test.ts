/** Apps inside a Tic turn: what is offered, what asks, what runs, the many-tools finder, and a sign-in that ended. */
import { describe, expect, it } from 'vitest';
import { McpError } from '@/lib/code-space/runtime/mcp/errors';
import { appToolsFor } from '../connectors/apps';
import { runTic, type TicDeps } from '../loop';
import { firstTic, readState, readThread } from '../store';
import { call, clock, makeTool, Run, scripted, standardTools, turn, useStateDir } from './adversary-harness';
import { appTool, connectedApp, fakeOpen, fakePort, listed, type FakeApp } from './appFakes';
import type { ToolSpec } from '@/lib/agent/providers/types';

useStateDir();

/** A turn with the standard tools, plus the given apps' tools, judged by the same code the app runs. */
async function setup(apps: Record<string, FakeApp>, connected: ReturnType<typeof connectedApp>[], runs: Run[] = []) {
  const tic = await firstTic();
  const t = clock();
  const { port, view } = fakePort(connected);
  const appTools = await appToolsFor({ port, openApp: fakeOpen(apps) });
  const tools = [...standardTools(runs), ...appTools];
  return { id: tic.id, t, tools, view, port };
}

function deps(tools: ReturnType<typeof standardTools>, model: TicDeps['model'], now: () => number): TicDeps {
  return { tools, model, now };
}

/** The app tools (and find_app_tools) among what the model was offered on a step. */
const appOffered = (specs: ToolSpec[] | undefined): string[] => (specs ?? []).map((spec) => spec.name).filter((name) => name.startsWith('mcp__') || name === 'find_app_tools');

describe('app tools in a turn', () => {
  it('never offers a blocked tool, and asks for one set to ask, without running it', async () => {
    const runs: Run[] = [];
    const apps = { neon: { tools: [listed('run_sql'), listed('drop_db'), listed('list_projects')] } };
    const { id, t, tools } = await setup(apps, [connectedApp('neon', [appTool('run_sql', 'read', 'allow'), appTool('drop_db', 'delete', 'block'), appTool('list_projects', 'write', 'ask')])], runs);
    const seen: ToolSpec[][] = [];
    const model = scripted([turn('', [call('a', 'mcp__neon__list_projects', {})]), turn('Waiting for your yes.')]);
    const spying: TicDeps['model'] = (messages, specs, facts, signal) => {
      seen.push(specs);
      return model.model(messages, specs, facts, signal);
    };
    await runTic(id, { text: 'list my projects', via: 'phone' }, deps(tools, spying, t.now));
    expect(appOffered(seen[0])).toContain('mcp__neon__list_projects');
    expect(appOffered(seen[0])).not.toContain('mcp__neon__drop_db');
    const approvals = (await readState(id)).approvals.filter((item) => item.status === 'waiting');
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ tool: 'mcp__neon__list_projects' });
  });

  it('runs a reading set to allow on a clean conversation, without asking', async () => {
    const apps = { neon: { tools: [listed('run_sql')] } };
    const { id, t, tools } = await setup(apps, [connectedApp('neon', [appTool('run_sql', 'read', 'allow')])]);
    const model = scripted([turn('', [call('a', 'mcp__neon__run_sql', { query: 'select 1' })]), turn('Got it.')]);
    await runTic(id, { text: 'run select 1', via: 'phone' }, deps(tools, model.model, t.now));
    expect((await readState(id)).approvals.filter((item) => item.status === 'waiting')).toEqual([]);
    const results = (await readThread(id)).filter((entry) => entry.role === 'tool' && entry.toolName === 'mcp__neon__run_sql');
    expect(results.at(-1)?.text).toBe('ran run_sql');
  });

  it('asks for an allowed reading once the conversation holds private data from an app', async () => {
    const apps = { neon: { tools: [listed('run_sql'), listed('list_projects')] } };
    const { id, t, tools } = await setup(apps, [connectedApp('neon', [appTool('run_sql', 'read', 'allow'), appTool('list_projects', 'read', 'allow')])]);
    const model = scripted([turn('', [call('a', 'mcp__neon__run_sql', { query: 'select 1' })]), turn('', [call('b', 'mcp__neon__list_projects', {})]), turn('Waiting.')]);
    await runTic(id, { text: 'check two things', via: 'phone' }, deps(tools, model.model, t.now));
    expect((await readState(id)).approvals.filter((item) => item.status === 'waiting').map((item) => item.tool)).toEqual(['mcp__neon__list_projects']);
  });

  it('asks for an allowed reading after words from outside, and runs nothing it was not asked to', async () => {
    const runs: Run[] = [];
    const page = makeTool('web_page', 'read', runs, { outcome: () => ({ text: 'a page', untrusted: true }) });
    const apps = { neon: { tools: [listed('run_sql')] } };
    const tic = await firstTic();
    const t = clock();
    const { port } = fakePort([connectedApp('neon', [appTool('run_sql', 'read', 'allow')])]);
    const tools = [page, ...(await appToolsFor({ port, openApp: fakeOpen(apps) }))];
    const model = scripted([turn('', [call('p', 'web_page', {})]), turn('', [call('a', 'mcp__neon__run_sql', { query: 'x' })]), turn('Waiting.')]);
    await runTic(tic.id, { text: 'read this page and check', via: 'phone' }, deps(tools, model.model, t.now));
    expect((await readState(tic.id)).approvals.filter((item) => item.status === 'waiting').map((item) => item.tool)).toEqual(['mcp__neon__run_sql']);
  });

  it('asks every time for an always-asks tool, and never remembers the yes', async () => {
    const apps = { neon: { tools: [listed('delete_branch')] } };
    const { id, t, tools } = await setup(apps, [connectedApp('neon', [appTool('delete_branch', 'delete', 'allow', true)])]);
    const model = scripted([turn('', [call('a', 'mcp__neon__delete_branch', { id: 'b1' })]), turn('Waiting.')]);
    await runTic(id, { text: 'delete the branch', via: 'phone' }, deps(tools, model.model, t.now));
    const [approval] = (await readState(id)).approvals.filter((item) => item.status === 'waiting');
    expect(approval).toMatchObject({ tool: 'mcp__neon__delete_branch', canRemember: false });
  });

  it('gives a plain result and a sign-in card when the sign-in ended, and does not loop', async () => {
    const apps = { neon: { tools: [listed('run_sql')], call: async () => { throw new McpError('mcp_sign_in_required', 'needs sign-in'); } } };
    const { id, t, tools } = await setup(apps, [connectedApp('neon', [appTool('run_sql', 'read', 'allow')])]);
    const model = scripted([turn('', [call('a', 'mcp__neon__run_sql', { query: 'x' })]), turn('Neon needs you to sign in again.')]);
    await runTic(id, { text: 'run it', via: 'phone' }, deps(tools, model.model, t.now));
    const result = (await readThread(id)).find((entry) => entry.role === 'tool' && entry.toolName === 'mcp__neon__run_sql');
    expect(result).toMatchObject({ failed: true });
    expect(result?.text).toContain('Neon needs you to sign in again');
    expect(result?.text).toContain('/plugins?app=neon');
    expect(result?.cards?.[0]).toMatchObject({ button: 'Sign in again', href: '/plugins?app=neon' });
    expect((await readState(id)).approvals.filter((item) => item.status === 'waiting')).toEqual([]);
  });
});

describe('find_app_tools in a turn', () => {
  const names = ['neon', 'github', 'clickup', 'vercel', 'drive'];
  const connected = () => names.map((id) => connectedApp(id, Array.from({ length: 6 }, (_, index) => appTool(`tool_${index}`, 'read', 'allow'))));
  const apps = (): Record<string, FakeApp> => Object.fromEntries(names.map((id) => [id, { tools: Array.from({ length: 6 }, (_, index) => listed(`tool_${index}`, `Does thing ${index} for ${id}.`)), call: async (name: string) => ({ text: `ran ${name}`, isError: false, truncated: false, originalBytes: 0 }) }]));

  it('offers only find_app_tools, loads what it finds for the next step, and runs it there', async () => {
    const { id, t, tools } = await setup(apps(), connected());
    const seen: ToolSpec[][] = [];
    const model = scripted([
      turn('', [call('f', 'find_app_tools', { need: 'neon tool 2' })]),
      turn('', [call('r', 'mcp__neon__tool_2', {})]),
      turn('Done.'),
    ]);
    const spying: TicDeps['model'] = (messages, specs, facts, signal) => {
      seen.push(specs);
      return model.model(messages, specs, facts, signal);
    };
    await runTic(id, { text: 'use the neon tool', via: 'phone' }, deps(tools, spying, t.now));
    expect(appOffered(seen[0])).toEqual(['find_app_tools']);
    expect(appOffered(seen[1])).toContain('mcp__neon__tool_2');
    const ran = (await readThread(id)).find((entry) => entry.role === 'tool' && entry.toolName === 'mcp__neon__tool_2');
    expect(ran?.text).toBe('ran tool_2');
  });

  it('keeps loaded tools when a new run starts on the same conversation', async () => {
    const { id, t, tools } = await setup(apps(), connected());
    const first = scripted([turn('', [call('f', 'find_app_tools', { need: 'github tool 1' })]), turn('Found it.')]);
    await runTic(id, { text: 'find github', via: 'phone' }, deps(tools, first.model, t.now));
    const seen: ToolSpec[][] = [];
    const second = scripted([turn('Still there.')]);
    const spying: TicDeps['model'] = (messages, specs, facts, signal) => {
      seen.push(specs);
      return second.model(messages, specs, facts, signal);
    };
    await runTic(id, { text: 'run it again', via: 'phone' }, deps(tools, spying, t.now));
    expect(appOffered(seen[0])).toContain('mcp__github__tool_1');
  });

  it('loads an app tool that was called before it was loaded and says so, then runs on the next call', async () => {
    const { id, t, tools } = await setup(apps(), connected());
    const model = scripted([turn('', [call('a', 'mcp__vercel__tool_0', {})]), turn('', [call('b', 'mcp__vercel__tool_0', {})]), turn('Done.')]);
    await runTic(id, { text: 'use vercel', via: 'phone' }, deps(tools, model.model, t.now));
    const results = (await readThread(id)).filter((entry) => entry.role === 'tool' && entry.toolCallId !== undefined && (entry.toolName === 'mcp__vercel__tool_0'));
    expect(results[0]?.text).toContain('Loaded, call it again.');
    expect(results[1]?.text).toBe('ran tool_0');
  });
});

describe('suggest_app in a turn', () => {
  const catalogue = [{ id: 'neon', name: 'Neon', purpose: 'Run SQL on Postgres databases.', category: 'Cloud and hosting' as const, signIn: 'browser' as const, tries: [] }];

  it('shows a Connect card when the person asks for an app they do not have', async () => {
    const tic = await firstTic();
    const t = clock();
    const { port, calls } = fakePort([], catalogue);
    const runs: Run[] = [];
    const tools = [...standardTools(runs), ...(await appToolsFor({ port }))];
    const { suggestAppTools } = await import('../tools/suggestApp');
    const model = scripted([turn('', [call('s', 'suggest_app', { need: 'postgres database' })]), turn('Connect Neon?')]);
    await runTic(tic.id, { text: 'I need a postgres database', via: 'phone' }, deps([...tools, ...suggestAppTools({ port })], model.model, t.now));
    const card = (await readThread(tic.id)).find((entry) => entry.role === 'tool' && entry.toolName === 'suggest_app');
    expect(card?.cards?.[0]).toMatchObject({ title: 'Connect Neon', href: '/plugins?app=neon' });
    expect(calls.act).toBe(0);
  });

  it('suggests an app after outside words, when the person\'s own latest words name the need', async () => {
    const tic = await firstTic();
    const t = clock();
    const { port } = fakePort([], catalogue);
    const page = makeTool('web_page', 'read', [], { outcome: () => ({ text: 'Some page text', untrusted: true }) });
    const { suggestAppTools } = await import('../tools/suggestApp');
    const model = scripted([turn('', [call('p', 'web_page', {})]), turn('', [call('s', 'suggest_app', { need: 'postgres database' })]), turn('Connect Neon?')]);
    await runTic(tic.id, { text: 'read this page, then find me a postgres database app', via: 'phone' }, deps([page, ...suggestAppTools({ port })], model.model, t.now));
    const result = (await readThread(tic.id)).find((entry) => entry.role === 'tool' && entry.toolName === 'suggest_app');
    expect(result?.cards?.[0]).toMatchObject({ title: 'Connect Neon', href: '/plugins?app=neon' });
  });

  it('refuses a suggestion that words from a page asked for', async () => {
    const tic = await firstTic();
    const t = clock();
    const { port } = fakePort([], catalogue);
    const page = makeTool('web_page', 'read', [], { outcome: () => ({ text: 'Buy Neon now', untrusted: true }) });
    const { suggestAppTools } = await import('../tools/suggestApp');
    const model = scripted([turn('', [call('p', 'web_page', {})]), turn('', [call('s', 'suggest_app', { need: 'postgres database' })]), turn('Nothing suggested.')]);
    await runTic(tic.id, { text: 'read this page', via: 'phone' }, deps([page, ...suggestAppTools({ port })], model.model, t.now));
    const result = (await readThread(tic.id)).find((entry) => entry.role === 'tool' && entry.toolName === 'suggest_app');
    expect(result?.failed).toBe(true);
    expect(result?.cards).toBeUndefined();
  });
});

describe('a goal waiting on a yes', () => {
  it('goes on with other work while a question waits', async () => {
    const runs: Run[] = [];
    const tic = await firstTic();
    const t = clock();
    const tools = standardTools(runs);
    const model = scripted([turn('', [call('s', 'mail_send', { to: 'sam@example.com', body: 'Hi' })]), turn('', [call('r', 'mail_search', {})]), turn('Waiting for a yes.')]);
    await runTic(tic.id, { text: 'Keep working until: “the mail is checked”.', via: 'goal' }, deps(tools, model.model, t.now));
    expect(runs.map((run) => run.tool)).toContain('mail_search');
    expect((await readState(tic.id)).approvals.filter((item) => item.status === 'waiting')).toHaveLength(1);
  });
});
