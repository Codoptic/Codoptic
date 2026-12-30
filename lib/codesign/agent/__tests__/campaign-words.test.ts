import { describe, expect, it } from 'vitest';
import { checkPlan } from '../plan';
import { workerSystem } from '../build';
import { LAYOUT_TOOL_SPECS } from '../layout-tools';

const social = {
  kind: 'social',
  title: 'Bakery launch',
  words: { headline: 'Fresh sourdough on Friday', body: 'Open late, while stock lasts.', button: 'Order ahead' },
  boards: [
    { name: 'Instagram square', purpose: 'Fresh sourdough on Friday', layout: 'social-announce', campaign: 'launch' },
    { name: 'LinkedIn banner', purpose: 'Fresh sourdough on Friday', layout: 'social-announce', campaign: 'launch' },
    { name: 'Story', purpose: 'Open late on Friday', layout: 'social-announce', campaign: 'launch' },
  ],
};

describe('boards of one campaign share one set of words', () => {
  it('keeps the shared words and each board\'s campaign in the checked plan', () => {
    const r = checkPlan(social);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.words).toEqual(social.words);
    expect(r.plan.boards.map((b) => b.campaign)).toEqual(['launch', 'launch', 'launch']);
  });

  it('tells the worker for each campaign board to use the shared words, cut to fit', () => {
    const r = checkPlan(social);
    if (!r.ok) throw new Error(r.errors.join('\n'));
    const text = workerSystem(r.plan, r.plan.boards[1]!);
    expect(text).toContain('"Fresh sourdough on Friday"');
    expect(text).toContain('"Order ahead"');
    expect(text).toMatch(/cut to fit/);
  });
});

describe('the plan_design tool description stays short for a small model', () => {
  it('is under 3,000 characters', () => {
    const spec = LAYOUT_TOOL_SPECS.find((t) => t.name === 'plan_design');
    expect(spec).toBeDefined();
    expect(spec!.description.length).toBeLessThan(3000);
  });
});
