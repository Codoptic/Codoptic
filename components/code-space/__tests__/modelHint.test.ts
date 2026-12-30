import { expect, it } from 'vitest';
import { displayModelId, modelHint, modelHintInGroup } from '@/lib/models/names';

it('says who serves a model only when two of that name are listed', () => {
  const all = ['nvidia/nvidia/nemotron-3-ultra', 'openrouter/nvidia/nemotron-3-ultra:free', 'groq/openai/gpt-oss-120b'];
  expect(all.map((model) => modelHint(model, all, 'FreeRouter'))).toEqual(['FreeRouter, served by NVIDIA', 'FreeRouter, served by OpenRouter', 'FreeRouter']);
});

it('shows the provider once for a group, and only who serves a model on the rest', () => {
  const all = ['nvidia/nvidia/nemotron-3-ultra', 'openrouter/nvidia/nemotron-3-ultra:free', 'groq/openai/gpt-oss-120b'];
  expect(all.map((model, index) => modelHintInGroup(model, all, 'FreeRouter', index === 0))).toEqual([
    'FreeRouter, served by NVIDIA',
    'served by OpenRouter',
    '',
  ]);
});

it('shows a doubled provider prefix once, and only in the words shown, never in the id', () => {
  expect(displayModelId('nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b')).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');
  expect(displayModelId('openrouter/nvidia/nemotron-3-ultra:free')).toBe('openrouter/nvidia/nemotron-3-ultra:free');
});
