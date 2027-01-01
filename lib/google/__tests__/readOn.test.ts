/**
 * A8: a long text is cut once and the cut says the real totals (90,000 characters is not "20,000 of 20,006"), and the person or the
 * model can read on from the place the last answer stopped. A short text has no notice at all.
 */
import { describe, expect, it } from 'vitest';
import { clip } from '../../tic/connectors/google';

const big = Array.from({ length: 90_000 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');

describe('a long text is cut with the real totals, and can be read on', () => {
  it('the first cut says 90,000 characters and names the next place to read from', () => {
    const out = clip(big);
    expect(out).toContain('showing characters 1 to 20,000 of 90,000');
    expect(out).toContain('from 20000');
    expect(out).not.toContain('of 20,006');
  });

  it('reading on from the offset gives the next part, and the parts join back to the whole', () => {
    const parts: string[] = [];
    let from = 0;
    for (let guard = 0; guard < 10; guard += 1) {
      const out = clip(big, from);
      const body = out.split('\n\n[')[0] ?? '';
      parts.push(body);
      const next = /from (\d+)\./.exec(out);
      if (!next) break;
      from = Number(next[1]);
    }
    expect(parts.join('')).toBe(big);
    expect(parts).toHaveLength(5);
  });

  it('a short text has no notice at all', () => {
    expect(clip('short text')).toBe('short text');
  });

  it('the last part says where it ends, and does not ask to read on', () => {
    const out = clip(big, 80_000);
    expect(out).toContain('[End: characters 80,001 to 90,000 of 90,000.]');
    expect(out).not.toContain('from ');
  });

  it('an offset past the end is the end, not an error', () => {
    expect(clip('abc', 99)).toBe('[End: the text has 3 characters, so there is nothing after character 3.]');
  });
});
