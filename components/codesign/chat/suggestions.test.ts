import { describe, expect, it } from 'vitest';
import { suggestionsFor } from './suggestions';

describe('suggestionsFor', () => {
  it('offers three things to ask when nothing is selected', () => {
    const s = suggestionsFor({ boardId: 'b1' });
    expect(s).toHaveLength(3);
    expect(s).toContain('Make the heading bolder');
    expect(s).toContain('Check this board for faults');
  });

  it('offers screen wording for a design of screens', () => {
    expect(suggestionsFor({ boardId: 'b1', kind: 'App screens' })).toContain('Add a second screen that matches');
  });

  it('asks about the selection when something is selected', () => {
    const s = suggestionsFor({ boardId: 'b1', selectedId: 'title' });
    expect(s).toHaveLength(3);
    expect(s).toContain('Make this bolder');
    expect(s).toContain('Check this for faults');
  });
});
