import { describe, expect, it } from 'vitest';
import { numberGoalOffered, proposeNumberGoalTool } from '@/lib/improve/cardTool';
import { CODE_CORE_TOOL_NAMES, CODE_MODE_TOOL_SPECS, codeModeToolSpecs, formatOnDemandToolCatalog } from '@/lib/code-space/runtime/tools/specs';
import { parseImproveCommand } from '@/lib/code-space/client/improveCommand';
import type { CodeAgentContext } from '@/lib/code-space/runtime/tools/context';

/** The card tool is checked with its own context and a recording emit: no model, no server. */
function ctxWith(extra: Record<string, unknown> = {}) {
  const events: unknown[] = [];
  const ctx = { root: '/nowhere', runId: 'run-1', permissionMode: 'code', emit: (event: unknown) => { events.push(event); }, ...extra } as unknown as CodeAgentContext;
  return { ctx, events };
}
const GOOD_INPUT = { command: 'npm run bench', ruleKind: 'line', pattern: 'time: ([0-9.]+)', direction: 'lower', reason: 'Make the bench faster.' };

describe('propose_number_goal: offered only in a plain Code turn', () => {
  it('is an on-demand tool, not a core one, so an ordinary turn does not carry its schema', () => {
    expect(CODE_CORE_TOOL_NAMES).not.toContain('propose_number_goal');
    expect(CODE_MODE_TOOL_SPECS.map((spec) => spec.name)).toContain('propose_number_goal');
    expect(codeModeToolSpecs(new Set()).map((spec) => spec.name)).not.toContain('propose_number_goal');
    expect(codeModeToolSpecs(new Set(['propose_number_goal'])).map((spec) => spec.name)).toContain('propose_number_goal');
    expect(formatOnDemandToolCatalog([])).toContain('propose_number_goal');
  });

  it('is offered in a plain Code run and not in Ask, Plan, helper, goal or unattended runs', () => {
    expect(numberGoalOffered({ permissionMode: 'code' })).toBe(true);
    expect(numberGoalOffered({ permissionMode: 'ask' })).toBe(false);
    expect(numberGoalOffered({ permissionMode: 'plan' })).toBe(false);
    expect(numberGoalOffered({ permissionMode: 'code', ownership: { allowedPaths: [], forbiddenPaths: [] } })).toBe(false);
    expect(numberGoalOffered({ permissionMode: 'code', isSubagent: true })).toBe(false);
    expect(numberGoalOffered({ permissionMode: 'code', approvalTimeoutMs: 60_000 })).toBe(false);
    expect(numberGoalOffered({ permissionMode: 'code', goesOnByItself: true })).toBe(false);
  });

  it('refuses the call in a run where it is not offered, and shows no card', async () => {
    const { ctx, events } = ctxWith({ permissionMode: 'ask' });
    const result = await proposeNumberGoalTool(ctx, { id: 'c1', name: 'propose_number_goal', input: GOOD_INPUT } as never);
    expect(result.isError).toBe(true);
    expect(events).toEqual([]);
  });
});

describe('propose_number_goal: the card goes into the conversation, nothing starts', () => {
  it('puts the proposal on the run feed as a pending status and makes no other change', async () => {
    const { ctx, events } = ctxWith();
    const result = await proposeNumberGoalTool(ctx, { id: 'c2', name: 'propose_number_goal', input: GOOD_INPUT } as never);
    expect(result.isError).toBeFalsy();
    expect(events).toHaveLength(1);
    const event = events[0] as { type: string; status: { id: string; status: string; improve: { settings: { command: string; direction: string }; reason: string } } };
    expect(event.type).toBe('agent_status');
    expect(event.status.status).toBe('pending');
    expect(event.status.improve.settings.command).toBe('npm run bench');
    expect(event.status.improve.settings.direction).toBe('lower');
    expect(event.status.improve.reason).toBe('Make the bench faster.');
    expect(result.content).toMatch(/Nothing has started/);
  });

  it('answers a card the schema refuses with words, and emits nothing', async () => {
    const { ctx, events } = ctxWith();
    const result = await proposeNumberGoalTool(ctx, { id: 'c3', name: 'propose_number_goal', input: { command: 'npm run bench', ruleKind: 'json', jsonPath: [], direction: 'lower', reason: 'x' } } as never);
    expect(result.isError).toBe(true);
    expect(events).toEqual([]);
  });
});

describe('/improve', () => {
  it('reads the sentence after the command, and an empty command is an empty card', () => {
    expect(parseImproveCommand('/improve make the build faster')).toEqual({ sentence: 'make the build faster' });
    expect(parseImproveCommand('/improve')).toEqual({ sentence: '' });
    expect(parseImproveCommand('/improvement plans')).toBeNull();
    expect(parseImproveCommand('make the build faster')).toBeNull();
  });
});
