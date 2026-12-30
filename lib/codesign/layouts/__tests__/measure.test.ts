import { describe, expect, it } from 'vitest';
import { findLayout } from '../catalogue';
import { fillLayoutMeasured, type Overflow } from '../fill';
import { THEMES } from '../themes';
import { sampleContent } from './samples';

describe('measured fill: overflow steps the type down, then refuses by name', () => {
  const layout = findLayout('slide-cover-split')!;
  const content = sampleContent(layout, 'typical');

  it('leaves a board alone when nothing overflows', async () => {
    const r = await fillLayoutMeasured(layout.id, { theme: THEMES[0]!.id, content }, async () => []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(Object.values(r.steps).every((s) => s === 0)).toBe(true);
  });

  it('steps the named slot down one step at a time, and stops at the most steps allowed', async () => {
    const seen: number[] = [];
    const r = await fillLayoutMeasured(layout.id, { theme: THEMES[0]!.id, content }, async (filled) => {
      seen.push(filled.steps.title ?? 0);
      const overflow: Overflow[] = filled.steps.title === undefined || (filled.steps.title ?? 0) < 2 ? [{ id: 'title', need: 120, room: 100 }] : [];
      return overflow;
    });
    expect(seen.slice(0, 3)).toEqual([0, 1, 2]);
    expect(r.ok).toBe(true);
  });

  it('refuses with the number of characters to cut when the slot still overflows at the smallest type', async () => {
    const r = await fillLayoutMeasured(layout.id, { theme: THEMES[0]!.id, content }, async () => [{ id: 'title', need: 200, room: 100 }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatch(/Cut about \d+ characters from it/);
  });

  it('never changes the text it was given', async () => {
    const r = await fillLayoutMeasured(layout.id, { theme: THEMES[0]!.id, content }, async (filled) => ((filled.steps.title ?? 0) < 1 ? [{ id: 'title', need: 120, room: 100 }] : []));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.steps.title).toBe(1);
    if (r.ok) expect(JSON.stringify(r.root)).toContain(String(content.title));
  });
});
