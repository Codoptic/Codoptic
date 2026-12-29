import { describe, expect, it } from 'vitest';
import { effortChoices, effortFieldsFor, effortLabel, effortOffLabel, effortWire, fitEffort, hasOffSwitch } from '../effort';

// Each family below is one whose current docs name a parameter (read 29 Dec 2026). Gemini is left out: its docs
// show a snake_case field on another API surface, which could not be confirmed for generateContent.

describe('Off is a real off, or it is Default', () => {
  it('labels Off only where a switch exists', () => {
    expect(effortOffLabel('deepseek', 'deepseek-v4-pro')).toBe('Off');
    expect(effortOffLabel('anthropic', 'claude-haiku-5-5')).toBe('Off');
    expect(effortOffLabel('anthropic', 'claude-opus-5-5')).toBe('Default');
    expect(effortOffLabel('freerouter', 'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b')).toBe('Off');
    expect(effortOffLabel('freerouter', 'openai/gpt-oss-120b')).toBe('Default');
    expect(effortOffLabel('local', 'gpt-oss:20b')).toBe('Default');
    expect(effortLabel('off', 'anthropic', 'claude-opus-5-5')).toBe('Default');
    expect(effortLabel('low', 'anthropic', 'claude-opus-5-5')).toBe('Low');
  });

  it('sends the disable form only where the docs give it', () => {
    expect(effortWire('deepseek', 'deepseek-v4-pro', 'off')).toEqual({ thinking: { type: 'disabled' } });
    expect(effortWire('anthropic', 'claude-haiku-5-5', 'off')).toEqual({ thinking: { type: 'disabled' } });
    expect(effortWire('anthropic', 'claude-opus-5-5', 'off')).toBeUndefined();
    expect(effortWire('mistral', 'mistral-medium-3-5', 'off')).toEqual({ reasoning_effort: 'none' });
    expect(effortWire('grok', 'grok-4.3', 'off')).toEqual({ reasoning_effort: 'none' });
  });

  it('offers Default and no Off where nothing switches thinking off', () => {
    expect(effortChoices('freerouter', 'openai/gpt-oss-120b')).toEqual(['off', 'low', 'medium', 'high']);
    expect(effortChoices('local', 'gpt-oss:20b')).toEqual(['off', 'low', 'medium', 'high']);
    expect(hasOffSwitch('anthropic', 'claude-opus-5-5')).toBe(false);
  });

  it('keeps Off on a model that has no switch when the level is asked to fit', () => {
    expect(fitEffort('low', ['off', 'high'])).toBe('high');
  });
});

describe('OpenAI, OpenRouter, Grok and Mistral', () => {
  it('OpenAI GPT-5 and GPT-6 families take reasoning_effort low, medium, high', () => {
    expect(effortChoices('openai', 'gpt-5.4')).toEqual(['off', 'low', 'medium', 'high']);
    expect(effortChoices('openai', 'gpt-6.3-astra')).toEqual(['off', 'low', 'medium', 'high']);
    expect(effortChoices('openai', 'gpt-4o')).toEqual([]);
    expect(effortWire('openai', 'gpt-5.4', 'low')).toEqual({ reasoning_effort: 'low' });
    expect(effortWire('openai', 'gpt-5.4', 'off')).toBeUndefined();
  });

  it('OpenRouter takes the reasoning object for OpenAI reasoning and Grok models', () => {
    expect(effortChoices('openrouter', 'openai/gpt-5.4')).toEqual(['off', 'low', 'medium', 'high']);
    expect(effortChoices('openrouter', 'x-ai/grok-4.6')).toEqual(['off', 'low', 'medium', 'high']);
    expect(effortChoices('openrouter', 'meta/llama')).toEqual([]);
    expect(effortWire('openrouter', 'openai/gpt-5.4', 'high')).toEqual({ reasoning: { effort: 'high' } });
    expect(effortWire('openrouter', 'openai/gpt-5.4', 'off')).toBeUndefined();
  });

  it('Grok 4.3 can be turned off with none; later Grok cannot', () => {
    expect(effortChoices('grok', 'grok-4.3')).toEqual(['off', 'low', 'medium']);
    expect(effortOffLabel('grok', 'grok-4.3')).toBe('Off');
    expect(effortChoices('grok', 'grok-4.6')).toEqual(['off', 'low', 'medium', 'high']);
    expect(effortOffLabel('grok', 'grok-4.6')).toBe('Default');
    expect(effortWire('grok', 'grok-4.6', 'high')).toEqual({ reasoning_effort: 'high' });
  });

  it('Mistral Small and Medium take high or none; Large 4 takes low to high', () => {
    expect(effortChoices('mistral', 'mistral-small-2603')).toEqual(['off', 'high']);
    expect(effortWire('mistral', 'mistral-small-2603', 'medium')).toEqual({ reasoning_effort: 'high' });
    expect(effortChoices('mistral', 'mistral-large-4-0')).toEqual(['off', 'low', 'medium', 'high']);
    expect(effortOffLabel('mistral', 'mistral-large-4-0')).toBe('Default');
    expect(effortWire('mistral', 'mistral-large-4-0', 'low')).toEqual({ reasoning_effort: 'low' });
  });
});

describe('the fields a request carries', () => {
  it('sends nothing for a silent-retry turn with thinking off', () => {
    expect(effortFieldsFor('deepseek', 'deepseek-v4-pro', { effort: 'high', thinkingOff: true })).toBeUndefined();
  });

  it('sends the Off form when Off is chosen, even on a turn that is thinking off', () => {
    expect(effortFieldsFor('deepseek', 'deepseek-v4-pro', { effort: 'off', thinkingOff: true })).toEqual({ thinking: { type: 'disabled' } });
  });

  it('sends nothing when no level was set', () => {
    expect(effortFieldsFor('openai', 'gpt-5.4', { effort: undefined })).toBeUndefined();
  });
});
