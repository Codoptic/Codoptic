import { describe, expect, it } from 'vitest';
import { wordTheme } from '../wordType';
import { themeFor } from '../themes';

describe('word type scale', () => {
  it('sets a title near 24 pt, sections near 15, subsections near 12 and body at 10.5 to 11', () => {
    const t = wordTheme(themeFor('editorial')).scale;
    expect(t.title).toBe(24);
    expect(t.heading).toBe(15);
    expect(t.sub).toBe(12);
    expect(t.body).toBeGreaterThanOrEqual(10.5);
    expect(t.body).toBeLessThanOrEqual(11);
  });

});
