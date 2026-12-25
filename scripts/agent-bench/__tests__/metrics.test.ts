import { describe, expect, it } from 'vitest';
import { splitTime, summariseFrames, type Frame } from '../metrics';

const frame = (t: number, event: Frame['event'], turn = 0): Frame => ({ t, turn, event });
const inner = (type: string, payload: Record<string, unknown> = {}) => ({ type: 'structured_event', event: { type, payload } });

/** One turn: a read, an edit that fails recoverably, a repeated read, a model turn, then the run ends. */
function oneTurn(): Frame[] {
  return [
    frame(0, { type: 'tool_start', tool: 'classify_task', input: {} }),
    frame(5, { type: 'tool_result', tool: 'classify_task', output: 'ok' }),
    frame(100, { type: 'tool_start', tool: 'read_file', input: { path: 'a.txt' } }),
    frame(150, { type: 'tool_result', tool: 'read_file', output: 'a' }),
    frame(300, { type: 'tool_start', tool: 'edit_file', input: { path: 'a.txt' } }),
    frame(400, { type: 'tool_result', tool: 'edit_file', output: 'no match', recoverable: true }),
    frame(500, { type: 'tool_start', tool: 'read_file', input: { path: 'a.txt' } }),
    frame(520, { type: 'tool_result', tool: 'read_file', output: 'a' }),
    frame(1000, inner('model.turn', { ms: 600, model: 'fr-code' })),
    frame(1000, inner('spend.updated', { costUsd: 0.01, inputTokens: 10, outputTokens: 5 })),
    frame(1100, inner('run.completed')),
  ];
}

describe('summariseFrames', () => {
  it('counts tools, failures, writes, repeated reads and the model that answered', () => {
    const m = summariseFrames(oneTurn());
    expect(m.tools).toEqual(['read_file', 'edit_file', 'read_file']);
    expect(m.toolCounts).toEqual({ read_file: 2, edit_file: 1 });
    expect(m.toolErrors).toBe(0);
    expect(m.recoverableErrors).toBe(1);
    expect(m.editFailures).toBe(1);
    expect(m.writeCalls).toBe(1);
    expect(m.repeatedReads).toBe(1);
    expect(m.turns).toBe(1);
    expect(m.modelsByTurn).toEqual(['fr-code']);
    expect(m.stop).toBe('run.completed');
    expect(m.spend).toMatchObject({ costUsd: 0.01 });
  });

  it('reads a provider outage kind from the event fields, not the reason text', () => {
    const m = summariseFrames([
      frame(10, inner('turn.retried', { attempt: 1, reason: 'something in prose', kind: 'rate_limit' })),
      frame(20, inner('run.failed', { message: 'The model is down', kind: 'no_first_token' })),
    ]);
    expect(m.outageRetries).toBe(1);
    expect(m.outageKinds).toEqual(['rate_limit']);
    expect(m.outage).toBe('no_first_token');
    expect(m.stop).toBe('run.failed');
  });

  it('does not call an agent failure an outage when no kind is recorded', () => {
    const m = summariseFrames([frame(10, inner('run.failed', { message: 'the model wrote bad code' }))]);
    expect(m.outage).toBeUndefined();
  });

  it('does not count an internal step as a model tool call', () => {
    expect(summariseFrames(oneTurn()).tools).not.toContain('classify_task');
  });
});

describe('splitTime', () => {
  it('splits wall time into model, tool, person and harness time', () => {
    const split = splitTime(oneTurn());
    // Wall is the last frame (1100). Model 600. Tools: read 50, edit 100, read 20, classify is internal so not counted.
    expect(split).toEqual({ wallMs: 1100, modelMs: 600, toolMs: 170, personMs: 0, harnessMs: 330 });
  });

  it('counts an ask tool as person time, not tool time', () => {
    const split = splitTime([
      frame(0, { type: 'tool_start', tool: 'ask_clarifying_questions', input: {} }),
      frame(60, { type: 'tool_result', tool: 'ask_clarifying_questions', output: 'answer' }),
      frame(100, inner('run.completed')),
    ]);
    expect(split).toEqual({ wallMs: 100, modelMs: 0, toolMs: 0, personMs: 60, harnessMs: 40 });
  });

  it('returns null, never zero, when a frame has no time', () => {
    expect(splitTime([{ t: Number.NaN, turn: 0, event: { type: 'text_delta' } }])).toBeNull();
    expect(splitTime([])).toBeNull();
  });

  it('returns null for the parts it cannot measure when a tool never returned', () => {
    const split = splitTime([frame(0, { type: 'tool_start', tool: 'edit_file', input: {} }), frame(50, inner('run.failed'))]);
    expect(split?.toolMs).toBeNull();
    expect(split?.harnessMs).toBeNull();
    expect(split?.modelMs).toBe(0);
  });

  it('measures each turn on its own clock', () => {
    const turn0 = [frame(0, inner('model.turn', { ms: 200 })), frame(200, inner('run.completed'))];
    const turn1 = [frame(0, inner('model.turn', { ms: 300 }), 1), frame(300, inner('run.completed'), 1)];
    expect(splitTime([...turn0, ...turn1])).toEqual({ wallMs: 500, modelMs: 500, toolMs: 0, personMs: 0, harnessMs: 0 });
  });
});
