import { expect, it } from 'vitest';
import { modelHint } from '@/lib/models/names';

it('says who serves a model only when two of that name are listed', () => {
  const all = ['nvidia/nvidia/nemotron-3-ultra', 'openrouter/nvidia/nemotron-3-ultra:free', 'groq/openai/gpt-oss-120b'];
  expect(all.map((model) => modelHint(model, all, 'FreeRouter'))).toEqual(['FreeRouter, served by NVIDIA', 'FreeRouter, served by OpenRouter', 'FreeRouter']);
});
