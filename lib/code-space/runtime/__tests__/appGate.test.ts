import { describe, expect, it } from 'vitest';
import { gateAppTool, type AppToolRule } from '../mcp/appGate';

const answer = (over: Partial<NonNullable<AppToolRule['answer']>> = {}) => ({
  permission: 'ask' as const,
  alwaysAsks: false,
  kind: 'read' as const,
  known: true,
  ...over,
});
const rule = (over: Partial<AppToolRule> = {}): AppToolRule => ({ server: 'neon', tool: 'run_sql', answer: answer(), agentOn: true, ...over });
const NO_SIGN_IN = false;

describe('gateAppTool: what an app tool may do without asking', () => {
  it('leaves a project server or an unknown tool to today\'s rule', () => {
    expect(gateAppTool(undefined, 'approval_required', NO_SIGN_IN).action).toBe('today');
  });

  it('runs an allowed tool of a connected app without a card', () => {
    const gate = gateAppTool(rule({ answer: answer({ permission: 'allow', kind: 'read' }) }), 'approval_required', NO_SIGN_IN);
    expect(gate.action).toBe('run');
  });

  it('asks for an ask tool, exactly as today', () => {
    expect(gateAppTool(rule({ answer: answer({ permission: 'ask', kind: 'write' }) }), 'approval_required', NO_SIGN_IN).action).toBe('today');
  });

  it('refuses a blocked tool, with words the model can use', () => {
    const gate = gateAppTool(rule({ answer: answer({ permission: 'block', kind: 'delete' }) }), 'approval_required', NO_SIGN_IN);
    expect(gate.action).toBe('refuse');
    expect(gate.message).toContain('blocked on the Plugins page');
    expect(gate.recoverable).toBe(false);
  });

  it('asks every time for an always-asks tool, whatever the setting, and never runs it on allow', () => {
    expect(gateAppTool(rule({ answer: answer({ permission: 'allow', alwaysAsks: true, kind: 'delete' }) }), 'approval_required', NO_SIGN_IN).action).toBe('ask_every_time');
    expect(gateAppTool(rule({ answer: answer({ permission: 'ask', alwaysAsks: true, kind: 'write' }) }), 'approval_required', NO_SIGN_IN).action).toBe('ask_every_time');
  });

  it('does not run an allow for an app the Plugins page does not know', () => {
    expect(gateAppTool(rule({ answer: answer({ permission: 'allow', known: false }) }), 'approval_required', NO_SIGN_IN).action).toBe('today');
  });

  it('refuses every tool of an app switched off for the coding agent', () => {
    const gate = gateAppTool(rule({ agentOn: false, answer: answer({ permission: 'allow' }) }), 'approval_required', NO_SIGN_IN);
    expect(gate.action).toBe('refuse');
    expect(gate.message).toContain('switched off for the coding agent');
  });

  it('plan and ask modes only read: an allowed read runs, an ask read asks, and a change is refused', () => {
    const inPlan = (over: Parameters<typeof answer>[0]) => gateAppTool(rule({ answer: answer(over) }), 'suggest_only', NO_SIGN_IN, true);
    expect(inPlan({ permission: 'allow', kind: 'read' }).action).toBe('run');
    expect(inPlan({ permission: 'ask', kind: 'read' }).action).toBe('ask');
    expect(inPlan({ permission: 'allow', kind: 'write' })).toMatchObject({ action: 'refuse', refused: 'mode' });
    expect(inPlan({ permission: 'allow', kind: 'delete' }).action).toBe('refuse');
  });

  it('a Code run that reviews each change asks before an app is changed, even when the page allows it', () => {
    const inReview = (over: Parameters<typeof answer>[0]) => gateAppTool(rule({ answer: answer(over) }), 'suggest_only', NO_SIGN_IN);
    expect(inReview({ permission: 'allow', kind: 'read' }).action).toBe('run');
    expect(inReview({ permission: 'allow', kind: 'write' }).action).toBe('ask');
    expect(inReview({ permission: 'allow', kind: 'delete', alwaysAsks: true }).action).toBe('ask_every_time');
    expect(inReview({ permission: 'block', kind: 'write' }).action).toBe('refuse');
  });

  it('full access runs what it runs today, including delete and money tools', () => {
    expect(gateAppTool(rule({ answer: answer({ permission: 'ask', alwaysAsks: true, kind: 'delete' }) }), 'full_access_local', NO_SIGN_IN).action).toBe('run');
  });

  it('a block still stops a tool at full access', () => {
    expect(gateAppTool(rule({ answer: answer({ permission: 'block' }) }), 'full_access_local', NO_SIGN_IN).action).toBe('refuse');
  });

  it('a helper keeps the same rule: its own autonomy is what counts, so it is never wider', () => {
    // A helper runs at suggest_only when its parent is in Plan: only reads run, whatever the app allows.
    expect(gateAppTool(rule({ answer: answer({ permission: 'allow', kind: 'write' }) }), 'suggest_only', NO_SIGN_IN, true).action).toBe('refuse');
  });

  it('an app whose sign-in ended is refused without another call, and the refusal says not to retry', () => {
    const gate = gateAppTool(rule({ answer: answer({ permission: 'allow' }) }), 'approval_required', true);
    expect(gate.action).toBe('refuse');
    expect(gate.message).toContain('sign in again');
    expect(gate.message).toContain('Do not retry');
    expect(gate.recoverable).toBe(false);
  });

  it('a missing answer from the Plugins page keeps today\'s rule (fails closed to ask)', () => {
    expect(gateAppTool(rule({ answer: null }), 'approval_required', NO_SIGN_IN).action).toBe('today');
  });
});
