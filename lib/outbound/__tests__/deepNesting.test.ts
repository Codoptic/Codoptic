import { describe, expect, it } from 'vitest';
import { slackText } from '../slack';

describe('a block nested too deep', () => {
  it('is shown as its words, and the bold in the rest of the message keeps its formatting', () => {
    const deep = `${'> '.repeat(60)}too deep to read`;
    const text = slackText(`${deep}\n\n**bold** word`);
    expect(text).toContain('too deep to read');
    expect(text).toContain('*bold* word');
  });
});
