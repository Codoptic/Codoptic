import { describe, expect, it } from 'vitest';
import type { PluginsView, ConnectedApp } from '@/lib/plugins/types';
import { finishAppRun, planAppRun, type AppSeams } from '../mcp/appRun';

const app = (id: string, over: Partial<ConnectedApp> = {}): ConnectedApp => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  catalogue: null,
  where: `https://${id}.example`,
  state: 'on',
  tools: [],
  defaults: { read: 'allow', write: 'ask' },
  agents: { code: true, tic: true },
  ...over,
});
const view = (connected: ConnectedApp[]): PluginsView => ({ connected, catalogue: [] });
const answer = { permission: 'allow' as const, alwaysAsks: false, kind: 'read' as const, known: true };

function seams(over: Partial<AppSeams> = {}): AppSeams {
  return {
    pluginsView: async () => view([app('neon'), app('vercel', { agents: { code: false, tic: true } }), app('sentry', { state: 'off' })]),
    permissionFor: async () => answer,
    ...over,
  };
}

describe('planAppRun: apps switched off for the coding agent are not started', () => {
  it('excludes a person-list app with agents.code false or state off, and keeps everything else', async () => {
    const plan = await planAppRun(seams());
    expect(plan.include({ name: 'neon', scope: 'user' })).toBe(true);
    expect(plan.include({ name: 'vercel', scope: 'user' })).toBe(false);
    expect(plan.include({ name: 'sentry', scope: 'user' })).toBe(false);
    // A project's own server with the same name as an app is not the app: it keeps today's rule.
    expect(plan.include({ name: 'vercel', scope: 'project' })).toBe(true);
    expect(plan.include({ name: 'docs', scope: 'user' })).toBe(true);
  });

  it('keeps every person-list server when the Plugins page cannot be read (fails to today\'s rule)', async () => {
    const plan = await planAppRun(seams({ pluginsView: async () => null }));
    expect(plan.include({ name: 'vercel', scope: 'user' })).toBe(true);
  });

  it('does not throw when the Plugins page throws', async () => {
    const plan = await planAppRun(seams({ pluginsView: async () => { throw new Error('boom'); } }));
    expect(plan.include({ name: 'vercel', scope: 'user' })).toBe(true);
  });
});

describe('finishAppRun: each tool of a connected person-list app gets its answer from the Plugins page', () => {
  it('gates an allowed tool to run, a blocked tool to refuse, and an always-asks tool to ask every time', async () => {
    const plan = await planAppRun(seams());
    const run = await finishAppRun(plan, [
      { name: 'mcp__neon__list_slow_queries', server: 'neon' },
      { name: 'mcp__neon__drop_project', server: 'neon' },
      { name: 'mcp__neon__run_sql', server: 'neon' },
      { name: 'mcp__docs__search', server: 'docs' },
    ], new Set(['neon', 'docs']), seams({
      permissionFor: async (_server, tool) => {
        if (tool === 'drop_project') return { ...answer, permission: 'allow', alwaysAsks: true, kind: 'delete' };
        if (tool === 'run_sql') return { ...answer, permission: 'block', kind: 'write' };
        return answer;
      },
    }), () => new Set());
    expect(run.gateFor('mcp__neon__list_slow_queries', 'approval_required').action).toBe('run');
    expect(run.gateFor('mcp__neon__drop_project', 'approval_required').action).toBe('ask_every_time');
    expect(run.gateFor('mcp__neon__run_sql', 'approval_required').action).toBe('refuse');
    expect(run.visible('mcp__neon__run_sql')).toBe(false);
    expect(run.visible('mcp__neon__list_slow_queries')).toBe(true);
    // docs is not a connected app: no rule, so today's rule applies.
    expect(run.gateFor('mcp__docs__search', 'approval_required').action).toBe('today');
  });

  it('a project server whose name matches an app is still asked as today', async () => {
    const plan = await planAppRun(seams());
    const run = await finishAppRun(plan, [{ name: 'mcp__neon__list_slow_queries', server: 'neon' }], new Set(), seams(), () => new Set());
    expect(run.gateFor('mcp__neon__list_slow_queries', 'approval_required').action).toBe('today');
  });

  it('an allow for an app the page does not know is asked as today', async () => {
    const plan = await planAppRun(seams());
    const run = await finishAppRun(plan, [{ name: 'mcp__neon__list_slow_queries', server: 'neon' }], new Set(['neon']), seams({
      permissionFor: async () => ({ ...answer, known: false }),
    }), () => new Set());
    expect(run.gateFor('mcp__neon__list_slow_queries', 'approval_required').action).toBe('today');
  });

  it('a permission the page cannot give keeps today\'s rule', async () => {
    const plan = await planAppRun(seams());
    const run = await finishAppRun(plan, [{ name: 'mcp__neon__run_sql', server: 'neon' }], new Set(['neon']), seams({
      permissionFor: async () => { throw new Error('gone'); },
    }), () => new Set());
    expect(run.gateFor('mcp__neon__run_sql', 'approval_required').action).toBe('today');
  });

  it('refuses a call to an app whose sign-in ended, without a retry', async () => {
    const plan = await planAppRun(seams());
    const run = await finishAppRun(plan, [{ name: 'mcp__neon__list_slow_queries', server: 'neon' }], new Set(['neon']), seams(), () => new Set(['neon']));
    expect(run.gateFor('mcp__neon__list_slow_queries', 'approval_required').action).toBe('refuse');
  });
});

describe('the run tells the model which apps are connected, in one line', () => {
  it('names the connected apps that are on and switched on for the agent', async () => {
    const plan = await planAppRun(seams());
    const run = await finishAppRun(plan, [], new Set(['neon']), seams(), () => new Set());
    expect(run.promptLine()).toBe('Connected apps: Neon. Find their tools with tool_search.');
  });

  it('adds no line when no app is connected, so ordinary runs do not grow', async () => {
    const plan = await planAppRun(seams({ pluginsView: async () => view([]) }));
    const run = await finishAppRun(plan, [], new Set(), seams({ pluginsView: async () => view([]) }), () => new Set());
    expect(run.promptLine()).toBe('');
  });
});
