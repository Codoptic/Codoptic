import { describe, expect, it } from 'vitest';
import { EXAMPLES } from '@/components/codesign/home/homeModel';
import { HOME_EXAMPLES, buildHomeExample, designWords, homeExample } from '../homeExamples';

describe('the examples on the home page', () => {
  it('has one example for each card, and the cards use the same kinds', () => {
    expect(HOME_EXAMPLES.map((e) => e.kind).sort()).toEqual(['app', 'document', 'poster', 'slide', 'social', 'web']);
    expect(EXAMPLES.map((e) => e.kind).sort()).toEqual(HOME_EXAMPLES.map((e) => e.kind).sort());
  });

  it('is built from a real layout for every example, with one board of a size', () => {
    for (const example of HOME_EXAMPLES) {
      const design = buildHomeExample(example);
      expect(design.boards).toHaveLength(1);
      expect(design.boards[0]!.w).toBeGreaterThan(0);
      expect(design.boards[0]!.h).toBeGreaterThan(0);
      expect(designWords(design).split(' ').length).toBeGreaterThan(5);
    }
  });

  it('shows the words of its card, so the picture matches what the card says', () => {
    for (const example of HOME_EXAMPLES) {
      const words = designWords(buildHomeExample(example)).toLowerCase();
      for (const must of example.mustShow) expect(words, `${example.kind} shows "${must}"`).toContain(must.toLowerCase());
    }
  });

  it('uses a different theme for each example, so they do not look alike', () => {
    const themes = HOME_EXAMPLES.map((e) => e.theme);
    expect(new Set(themes).size).toBe(themes.length);
  });

  it('finds the example for a card kind, and none for an unknown one', () => {
    expect(homeExample('social')?.layout).toBe('social-announce');
    expect(homeExample('nope')).toBeUndefined();
  });
});
