import { describe, expect, it } from 'vitest';
import { oneSentence } from '../diagramAgent';

describe('oneSentence', () => {
  it('keeps the first sentence and drops any pasted diagram', () => {
    const text = 'Mapped the API and the store. Checked the layers.\n```\nA > B: calls\n```';
    expect(oneSentence(text)).toBe('Mapped the API and the store.');
  });

  it('returns an empty string for an empty answer', () => {
    expect(oneSentence('   ')).toBe('');
  });

  it('caps a long sentence with an ellipsis so the trust line stays one line', () => {
    const long = 'word '.repeat(200);
    const out = oneSentence(long);
    expect(out.length).toBeLessThanOrEqual(240);
    expect(out.endsWith('…')).toBe(true);
  });
});
