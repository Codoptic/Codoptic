import { describe, expect, it } from 'vitest';
import { helperEffort, runEffortFor, turnEffort } from '../runEffort';

describe('a helper inherits the level of the run that started it', () => {
  it('takes the parent level, Off included', () => {
    expect(helperEffort({ thinking: 'on', effort: 'high' }, {})).toEqual({ effort: 'high' });
    expect(helperEffort({ effort: 'off' }, {})).toEqual({ effort: 'off' });
  });

  it('takes nothing when the parent has no level', () => {
    expect(helperEffort({}, {})).toEqual({});
  });

  it('a writer helper still gets the level, and its turns are kept thinking-off by the loop', () => {
    expect(helperEffort({ thinking: 'on', effort: 'low' }, { ownedFiles: ['a.ts'] })).toEqual({ effort: 'low' });
    expect(turnEffort({ effort: 'low', thinking: 'off' }, false)).toEqual({});
  });
});

describe('the loop passes the level to each model call', () => {
  it('sends the run level on an ordinary turn', () => {
    expect(turnEffort({ effort: 'medium', thinking: 'on' }, false)).toEqual({ effort: 'medium' });
  });

  it('sends Off too, so a model with a real off gets it', () => {
    expect(turnEffort({ effort: 'off' }, false)).toEqual({ effort: 'off' });
  });

  it('sends nothing when no level was set', () => {
    expect(turnEffort({}, false)).toEqual({});
  });

  it('sends nothing on a long-write turn, a thinking-off turn, or once thinking was stopped for the run', () => {
    expect(turnEffort({ effort: 'high', thinking: 'on', longWrite: {} }, false)).toEqual({});
    expect(turnEffort({ effort: 'high', thinking: 'off' }, false)).toEqual({});
    expect(turnEffort({ effort: 'high', thinking: 'on' }, true)).toEqual({});
  });
});

describe('a run takes its level from the request', () => {
  it('a level makes the run think; Off does not', () => {
    expect(runEffortFor({ effort: 'low' })).toEqual({ thinking: 'on', effort: 'low' });
    expect(runEffortFor({ effort: 'off' })).toEqual({ effort: 'off' });
  });
});

describe('the run records its level and the label the picker showed', () => {
  it('Off reads Default for a model with no real off', async () => {
    const { effortPayload } = await import('../runEffort');
    expect(effortPayload({ effort: 'off', providerId: 'anthropic', model: 'claude-opus-5-5' })).toEqual({ effort: 'off', effortLabel: 'Default' });
    expect(effortPayload({ effort: 'off', providerId: 'deepseek', model: 'deepseek-v4-pro' })).toEqual({ effort: 'off', effortLabel: 'Off' });
    expect(effortPayload({ thinking: true, providerId: 'freerouter', model: 'openai/gpt-oss-120b' })).toEqual({ effort: 'medium', effortLabel: 'Medium' });
    expect(effortPayload({ providerId: 'freerouter', model: 'x' })).toEqual({});
  });
});
