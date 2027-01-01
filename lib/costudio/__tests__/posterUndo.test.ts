import { describe, expect, it } from 'vitest';
import { apply } from '../ops';
import { project } from './fixtures';

describe('undo of the start picture', () => {
  it('a film whose start picture was none gets none back after a change and its undo, not a missing picture', () => {
    const before = project({ poster: null });
    const changed = apply(before, [{ op: 'set_poster', shot: null, at: 0 }]);
    if (!changed.ok) throw new Error(changed.error);
    expect(changed.project.poster).toBeNull();
    // The inverse list is kept in the film's history as JSON and read back by the undo: it must keep the none.
    const inverse = JSON.parse(JSON.stringify(changed.inverse));
    const undone = apply(changed.project, inverse, { internal: true });
    if (!undone.ok) throw new Error(undone.error);
    expect(undone.project.poster).toBeNull();
  });

  it('a film with no start picture key gets no key back after Undo', () => {
    const before = project();
    delete (before as { poster?: unknown }).poster;
    const changed = apply(before, [{ op: 'set_poster', shot: null, at: 0 }]);
    if (!changed.ok) throw new Error(changed.error);
    const undone = apply(changed.project, JSON.parse(JSON.stringify(changed.inverse)), { internal: true });
    if (!undone.ok) throw new Error(undone.error);
    expect('poster' in undone.project).toBe(false);
  });
});
