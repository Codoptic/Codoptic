import { describe, expect, it } from 'vitest';
import { emptyRunInfo, formatDuration, formatTokens, laneForTool, reduceRunInfo, type RunInfo } from '../runInfo';
import type { AgentEvent, AgentEventType } from '../runtime/events';

const event = (sequence: number, type: AgentEventType, payload: unknown = {}, runId = 'r1'): AgentEvent => ({ id: `e${sequence}`, type, payload, runId, createdAt: sequence * 1000, sequence });
const run = (events: AgentEvent[], from?: RunInfo) => events.reduce<RunInfo | undefined>((info, next) => reduceRunInfo(info, next), from);
const turn = (sequence: number, model: string, tokens = 100) => event(sequence, 'model.turn', { model, provider: 'freerouter', promptTokens: tokens, completionTokens: 10 });

describe('run info', () => {
  it('adds up tokens and draws the lanes in order', () => {
    const info = run([
      event(1, 'run.created'), event(2, 'tool.started', { tool: 'read_file' }), turn(3, 'a/x'), event(4, 'tool.started', { tool: 'edit_file' }),
      event(5, 'tool.started', { tool: 'run_command' }), event(6, 'validation.failed', { command: 'npm test', status: 'failed' }), event(7, 'run.completed'),
    ])!;
    expect(info).toMatchObject({ startedAt: 1000, endedAt: 7000, inputTokens: 100, outputTokens: 10, turns: 1, model: 'a/x', modelChanges: 0 });
    expect(info.stretches.map((item) => item.lane)).toEqual(['plan', 'edit', 'test']);
    expect(info.marks).toEqual([{ kind: 'failed', at: 6000, lane: 'test', text: 'npm test failed' }]);
  });

  it('adds up model time and the time it stood waiting for you, counting two requests at once only once', () => {
    const info = run([
      event(1, 'run.created'), event(2, 'model.turn', { model: 'a/x', ms: 30_000 }), event(3, 'model.turn', { model: 'a/x', ms: 12_000 }),
      event(10, 'tool.approval.required', { toolCallId: 'p' }), event(12, 'tool.approval.required', { toolCallId: 'q' }),
      event(20, 'tool.approved', { toolCallId: 'p' }), event(25, 'tool.rejected', { toolCallId: 'q' }), event(26, 'tool.approved', { toolCallId: 'other' }),
    ])!;
    expect(info).toMatchObject({ modelMs: 42_000, waitedMs: 15_000 });
    expect(info.waiting).toBeUndefined();
  });

  it('does not count a trust or tool-server question as standing still: the run goes on beside it', () => {
    const info = run([event(1, 'run.created'), event(2, 'tool.approval.required', { toolCallId: 'trust:ab' }), event(3, 'tool.approval.required', { toolCallId: 'mcp:cd' })])!;
    expect(info.waiting).toBeUndefined();
  });

  it('counts a replayed event once', () => {
    const events = [event(1, 'run.created'), turn(2, 'a/x'), turn(3, 'a/x')];
    const once = run(events)!;
    expect(run(events.slice(1), once)).toBe(once);
  });

  it('marks a change of model and logs the requests that failed', () => {
    const info = run([event(1, 'run.created'), turn(2, 'a/x'), event(3, 'model.attempt', { provider: 'freerouter', model: 'a/x', outcome: 'stalled', ms: 90_000 }), turn(4, 'b/y')])!;
    expect(info.modelChanges).toBe(1);
    expect(info.marks[0]).toMatchObject({ kind: 'model', text: 'Model changed to y' });
    expect(info.problems).toEqual([{ at: 3000, provider: 'freerouter', model: 'a/x', outcome: 'stalled', ms: 90_000 }]);
  });

  it('starts again for a new run, goes on for the checks of the same one, and keeps an active goal', () => {
    const goal = { condition: 'c', status: 'active', maxMs: 1, usedMs: 0, checkCount: 0 };
    const first = run([event(1, 'run.created'), event(2, 'goal.updated', goal), turn(3, 'a/x')])!;
    expect(run([event(4, 'run.created')], first)!.turns).toBe(1);
    expect(run([event(1, 'run.created', {}, 'r2')], first)).toMatchObject({ runId: 'r2', turns: 0, goal: { condition: 'c' } });
  });

  it('marks each goal check once', () => {
    const goal = (checkCount: number, met: boolean) => ({ condition: 'c', status: met ? 'met' : 'active', maxMs: 1, usedMs: 0, checkCount, lastCheck: { at: 1, met, reason: 'why' } });
    const info = run([event(1, 'run.created'), event(2, 'goal.updated', goal(1, false)), event(3, 'goal.updated', goal(1, false)), event(4, 'goal.updated', goal(2, true))])!;
    expect(info.marks.map((item) => item.kind)).toEqual(['goal', 'passed']);
  });

  it('ignores events before a run, unknown tools and names from the prototype', () => {
    expect(reduceRunInfo(undefined, turn(1, 'a'))).toBeUndefined();
    expect(laneForTool('constructor')).toBe('plan');
    const info = emptyRunInfo(0);
    expect(reduceRunInfo(info, event(1, 'memory.read'))).toBe(info);
  });

  it('writes times and token counts shortly', () => {
    expect([5_000, 65_000, 3_600_000, 3_900_000].map(formatDuration)).toEqual(['5 s', '1 min', '1 h', '1 h 5 min']);
    expect([999, 212_000, 999_600].map(formatTokens)).toEqual(['999', '212k', '1.0M']);
  });
});
