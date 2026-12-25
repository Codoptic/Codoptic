import { describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { isBigStep, type Step } from '../tools/bigStep';

const step = (over: Partial<Step>): Step => ({ action: 'click', key: '', enter: false, submits: false, words: 'Click the button "Next"', site: 'a.example', page: 'A', runId: String(Math.random()), ...over });
const ctx = { modelSession: { id: 'freerouter', apiKey: 'k', model: 'fr-code' } as never };
const says = (consequence?: string) => vi.fn(async () => ({ content: '', toolCalls: consequence ? [{ id: '1', name: 'judge_step', input: { consequence } }] : [] }) as unknown as AssistantTurn);

describe('whether a step on an allowed site still asks', () => {
  it('settles forms and keys from the page itself, whatever a model would say', async () => {
    const ask = says('none');
    expect(await isBigStep(step({ submits: true }), ctx, ask)).toBe(true);
    // An extension too old to report forms.
    expect(await isBigStep(step({ submits: undefined }), ctx, ask)).toBe(true);
    expect(await isBigStep(step({ action: 'press', key: 'Enter' }), ctx, ask)).toBe(true);
    expect(await isBigStep(step({ action: 'press', key: '#' }), ctx, ask)).toBe(true);
    expect(await isBigStep(step({ action: 'type', enter: true }), ctx, ask)).toBe(true);
    expect(await isBigStep(step({ action: 'press', key: 'Enter', search: true }), ctx, ask)).toBe(false);
    expect(await isBigStep(step({ action: 'press', key: 'Tab' }), ctx, ask)).toBe(false);
    expect(await isBigStep(step({ action: 'type' }), ctx, ask)).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks the person unless the model clearly says nothing follows', async () => {
    expect(await isBigStep(step({}), ctx, says('none'))).toBe(false);
    for (const answer of ['deletes', 'unsure', 'fine', undefined]) expect(await isBigStep(step({}), ctx, says(answer)), String(answer)).toBe(true);
    expect(await isBigStep(step({}), ctx, vi.fn(async () => { throw new Error('429'); }))).toBe(true);
    expect(await isBigStep(step({}), {}, says('none'))).toBe(true);
  });

  it('asks the model once for the same step in a run', async () => {
    const ask = says('none');
    const same = step({});
    await isBigStep(same, ctx, ask);
    await isBigStep(same, ctx, ask);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
