import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { draftOf, heldFor, KEEP_MS, keep, keptAt, saveDraft, saveHeld } from '../kept';

describe('what the person typed, kept on this phone', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('keeps a value for a day and then lets it go', () => {
    keep('x', { a: 1 }, 1_000);
    expect(keptAt('x', 1_000 + KEEP_MS)).toEqual({ a: 1 });
    expect(keptAt('x', 1_000 + KEEP_MS + 1)).toBeNull();
    expect(localStorage.getItem('codoptic:phone-kept:x')).toBeNull();
  });

  it('clears on null or an empty list', () => {
    keep('c', ['one']);
    keep('c', []);
    expect(keptAt('c')).toBeNull();
  });

  it('keeps the words and the names of attachments, never the files', () => {
    saveDraft('run:r', { text: 'fix it', names: ['shot.png'] });
    expect(draftOf('run:r')).toEqual({ text: 'fix it', names: ['shot.png'] });
    saveDraft('run:r', { text: '', names: [] });
    expect(draftOf('run:r')).toBeNull();
  });

  it('holds a message per session, in the order written', () => {
    saveHeld('r', [{ requestId: 'a', runId: 'r', text: 'first', at: 1 }, { requestId: 'b', runId: 'r', text: 'second', at: 2 }]);
    expect(heldFor('r').map((item) => item.text)).toEqual(['first', 'second']);
    expect(heldFor('other')).toEqual([]);
    saveHeld('r', []);
    expect(heldFor('r')).toEqual([]);
  });

  it('survives a broken store without throwing', () => {
    localStorage.setItem('codoptic:phone-kept:bad', '{not json');
    expect(keptAt('bad')).toBeNull();
  });
});
