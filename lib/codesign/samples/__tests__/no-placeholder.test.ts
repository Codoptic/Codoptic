import { describe, expect, it } from 'vitest';
import { EXAMPLES } from '../../../../components/codesign/home/homeModel';
import { SAMPLES } from '../index';

/** A sample or example is what a person sees first, so it must read as finished: no placeholder words or marker brackets. */
const MARKER = /\[[^\]]*\]|placeholder/i;

describe('samples and examples read as finished', () => {
  for (const sample of SAMPLES) {
    it(`${sample.id}: title, board names and HTML have no placeholder words`, () => {
      const text = [sample.title, ...sample.boards.map((b) => `${b.name}\n${b.html}`)].join('\n');
      expect(text).not.toMatch(/placeholder/i);
      expect(text.match(/\[[A-Z][^\]]*\]/g) ?? []).toEqual([]);
    });
  }

  it('home examples have no placeholder words', () => {
    for (const e of EXAMPLES) expect(`${e.text} ${e.kind}`).not.toMatch(MARKER);
  });
});
