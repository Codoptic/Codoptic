import { beforeEach, describe, expect, it } from 'vitest';
import {
  asEffortLevel,
  effortChoices,
  effortFromSavedThinking,
  effortRefusedBy,
  effortWire,
  thinkWire,
  fitEffort,
  forgetEffortRefusals,
  rememberEffortRefusal,
  requestedEffort,
} from '../effort';

describe('levels', () => {
  it('reads only the four levels', () => {
    expect(['off', 'low', 'medium', 'high'].map(asEffortLevel)).toEqual(['off', 'low', 'medium', 'high']);
    expect(asEffortLevel('deep')).toBeUndefined();
    expect(asEffortLevel(undefined)).toBeUndefined();
  });

  it('prefers the level, else maps the old on/off switch (on is Medium)', () => {
    expect(requestedEffort({ effort: 'high', thinking: false })).toBe('high');
    expect(requestedEffort({ thinking: true })).toBe('medium');
    expect(requestedEffort({ thinking: false })).toBe('off');
    expect(requestedEffort({})).toBeUndefined();
  });

  it('migrates a saved on/off choice: on becomes Medium, off stays Off, a saved level wins', () => {
    expect(effortFromSavedThinking(true)).toBe('medium');
    expect(effortFromSavedThinking(false)).toBe('off');
    expect(effortFromSavedThinking(true, 'low')).toBe('low');
    expect(effortFromSavedThinking(undefined)).toBeUndefined();
  });
});

describe('what each model takes', () => {
  it('offers the full set to a model with a level setting', () => {
    expect(effortChoices('anthropic', 'claude-sonnet-5-6')).toEqual(['off', 'low', 'medium', 'high']);
    expect(effortChoices('freerouter', 'openai/gpt-oss-120b')).toEqual(['off', 'low', 'medium', 'high']);
  });

  it('offers only Off and Medium to an on/off-only model', () => {
    expect(effortChoices('freerouter', 'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b')).toEqual(['off', 'medium']);
    expect(effortChoices('nvidia', 'nvidia/nemotron-3-nano')).toEqual(['off', 'medium']);
    expect(effortChoices('local', 'qwen3:4b')).toEqual(['off', 'medium']);
  });

  it('offers Default, not Off, to a model that cannot turn thinking off', () => {
    expect(effortChoices('local', 'gpt-oss:20b')).toEqual(['off', 'low', 'medium', 'high']);
  });

  it('offers no setting for a provider that takes none', () => {
    expect(effortChoices('gemini', 'gemini-3.1-pro-preview')).toEqual([]);
    expect(effortChoices('grok', 'grok-4')).toEqual([]);
  });

  it('moves a level the model does not take to the nearest one it takes', () => {
    expect(fitEffort('high', ['off', 'medium'])).toBe('medium');
    expect(fitEffort('low', ['off', 'medium'])).toBe('medium');
    expect(fitEffort('off', ['low', 'medium', 'high'])).toBeUndefined();
    expect(fitEffort('high', [])).toBeUndefined();
  });
});

describe('what is sent', () => {
  it('sends the level as reasoning_effort to FreeRouter and DeepSeek', () => {
    expect(effortWire('freerouter', 'openai/gpt-oss-120b', 'high')).toEqual({ reasoning_effort: 'high' });
    expect(effortWire('deepseek', 'deepseek-v4-pro', 'low')).toEqual({ reasoning_effort: 'low' });
  });

  it('sends nothing for Off, or for a switch-only model at Medium', () => {
    expect(effortWire('freerouter', 'openai/gpt-oss-120b', 'off')).toBeUndefined();
    expect(effortWire('freerouter', 'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b', 'medium')).toBeUndefined();
    expect(effortWire('freerouter', 'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b', undefined)).toBeUndefined();
  });

  it('sends output_config.effort to Anthropic', () => {
    expect(effortWire('anthropic', 'claude-opus-5-5', 'medium')).toEqual({ output_config: { effort: 'medium' } });
  });

  it('sends a named level to gpt-oss on Ollama, and true to other thinking models', () => {
    expect(thinkWire('gpt-oss:20b', 'low')).toEqual({ think: 'low' });
    expect(thinkWire('qwen3:4b', 'medium')).toEqual({ think: true });
    expect(thinkWire('qwen3:4b', 'off')).toBeUndefined();
  });

  it('sends nothing to a provider with no setting', () => {
    expect(effortWire('gemini', 'gemini-3.1-pro-preview', 'high')).toBeUndefined();
  });
});

describe('a refused parameter is remembered per model', () => {
  beforeEach(() => forgetEffortRefusals());

  it('is kept for that model only', () => {
    expect(effortRefusedBy('anthropic', 'claude-haiku-4-5', 'level')).toBe(false);
    rememberEffortRefusal('anthropic', 'claude-haiku-4-5', 'level');
    expect(effortRefusedBy('anthropic', 'claude-haiku-4-5', 'level')).toBe(true);
    expect(effortRefusedBy('anthropic', 'claude-opus-5-5', 'level')).toBe(false);
    expect(effortRefusedBy('anthropic', 'claude-haiku-4-5', 'off')).toBe(false);
  });
});
