import { describe, expect, it } from 'vitest';
import { cutWords, phoneText } from '../markdown';

describe('phone text', () => {
  it('shows the words of Markdown without its marks', () => {
    expect(phoneText('**Bold**, _it_, ~~gone~~ and `code`')).toBe('Bold, it, ~~gone~~ and code');
  });

  it('turns a table into one name: value line per row', () => {
    expect(phoneText('| Name | Status |\n|---|---|\n| Ana | Done |\n| Ben | Open |')).toBe('Name: Ana, Status: Done\nName: Ben, Status: Open');
  });

  it('keeps the text of a code block', () => {
    const words = phoneText('Run:\n\n```\nnpm test\n```');
    expect(words).toContain('npm test');
    expect(words).not.toContain('```');
  });

  it('removes a secret before it can be cut', () => {
    const words = phoneText('key sk-abcdefghijklmnopqrstuvwx here');
    expect(words).not.toContain('sk-abcdefghijklmnopqrstuvwx');
  });

  it('cuts at a word boundary with an ellipsis and never goes over the limit', () => {
    expect(cutWords('one two three four five', 12)).toBe('one two…');
    expect(cutWords('short', 12)).toBe('short');
    expect(cutWords('x'.repeat(40), 12).length).toBeLessThanOrEqual(12);
  });
});
