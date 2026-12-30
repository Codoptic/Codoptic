import { describe, expect, it, vi, beforeEach } from 'vitest';
import { codesignSlides } from '../codesignSlides';
import type { DocumentModel } from '../model';

const checked = vi.hoisted(() => ({ calls: 0, failFirst: 1 }));
vi.mock('../../codesign/export/drawnCheck', () => ({
  checkDrawnFile: vi.fn(async () => {
    checked.calls += 1;
    return checked.calls <= checked.failFirst ? [{ page: 1, kind: 'overlap', detail: 'a overlaps b' }] : [];
  }),
}));

const deck: DocumentModel = { kind: 'deck', title: 'Garden plan (invented)', theme: 'plain', pages: [
  { title: 'Garden plan (invented)', blocks: [{ type: 'text', text: 'An invented plan for a shared garden' }] },
  { title: 'Next steps', blocks: [{ type: 'bullets', items: ['Confirm the site', 'Order the tank'] }] },
] };

describe('the drawn check decides whether a deck is handed over', () => {
  beforeEach(() => {
    checked.calls = 0;
    checked.failFirst = 1;
  });

  it('fits the deck again when the drawn file fails, and says so', async () => {
    const out = await codesignSlides(deck, new Map());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(checked.calls).toBe(2);
    expect(out.notes.join(' ')).toContain('fitted again 1 time');
  }, 120_000);

  it('says so when every attempt fails, after three attempts', async () => {
    checked.failFirst = 99;
    const out = await codesignSlides(deck, new Map());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(checked.calls).toBe(3);
    expect(out.notes.join(' ')).toContain('still has 1 overlapping or off-page problem after 3 attempts');
  }, 120_000);
});
