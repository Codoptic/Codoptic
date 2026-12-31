import { describe, expect, it } from 'vitest';
import { Plus } from 'lucide-react';
import { headerSlotClass, headerTextClass } from './headerWidth';

describe('headerSlotClass', () => {
  it('moves export, hand to code, present and 100% into the More menu below 1440 px', () => {
    for (const id of ['export', 'to-code', 'present', 'actual']) {
      expect(headerSlotClass({ id, label: id }, false)).toBe('hidden min-[1440px]:inline-flex');
    }
  });

  it('keeps the drawing tools to a large screen and the phone-only hides as before', () => {
    expect(headerSlotClass({ id: 'add-text', label: 'Add text', desktopOnly: true }, false)).toBe('hidden lg:inline-flex');
    expect(headerSlotClass({ id: 'note', label: 'Note' }, true)).toBe('hidden md:inline-flex');
    expect(headerSlotClass({ id: 'undo', label: 'Take back' }, false)).toBe('inline-flex');
  });
});

describe('headerTextClass', () => {
  it('collapses a label to its icon below 1440 px, and keeps text-only items', () => {
    expect(headerTextClass({ id: 'fit', label: 'Fit', icon: Plus })).toBe('hidden min-[1440px]:inline');
    expect(headerTextClass({ id: 'zoom', label: 'Zoom', text: '90%' })).toBeUndefined();
  });
});
