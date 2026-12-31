/** The reply names a board that still has faults, once, in plain words. A repair never leaves a word out, so none is named. */
import { describe, expect, it } from 'vitest';
import type { Finding } from '../../types';
import { faultSentence, repairNotes } from '../repair';

const f = (rule: Finding['rule'], level: Finding['level'] = 'fault'): Finding => ({ rule, level, board: 'b1', text: rule });

describe('the sentence that names a board in the reply', () => {
  it('says words do not fit, and what to do', () => {
    expect(faultSentence([f('overflow'), f('overlap')])).toBe('some words do not fit. Shorten them or pick another layout.');
  });

  it('says text is hard to read, when the fault is contrast', () => {
    expect(faultSentence([f('contrast')])).toBe('some text is hard to read on its background. Pick another colour or another layout.');
  });
});

describe('the lines a repair adds to the reply', () => {
  it('names a board that still has faults, once, in the form Problem: some words do not fit', () => {
    const lines = repairNotes({ b2: { status: 'handed-over', rounds: 1, faults: [f('overflow')], advice: [] } }, { b2: 'Problem' });
    expect(lines).toEqual(['Problem: some words do not fit. Shorten them or pick another layout.']);
  });

  it('says nothing about a clean board', () => {
    expect(repairNotes({ b1: { status: 'clean', rounds: 0, faults: [], advice: [] } }, { b1: 'Cover' })).toEqual([]);
  });

  it('never says a word was left out: a repair keeps every word, so the reply has no such line', () => {
    expect(repairNotes({ b3: { status: 'clean', rounds: 0, faults: [], advice: [] } }, { b3: 'Traction' })).toEqual([]);
  });
});
