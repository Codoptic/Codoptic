import { describe, expect, it } from 'vitest';
import { checkComment } from '@/lib/share/comments';
import { pageHtml } from '@/lib/share/page';

describe('F11 direction marks are taken out of names and comments', () => {
  it('a comment with a right-to-left override keeps its words and loses the marks', () => {
    const checked = checkComment({ text: 'pay \u202Eoof.exe\u202C now' }, []);
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.text).toBe('pay oof.exe now');
  });

  it('isolates and left-to-right marks are removed from a name too', () => {
    const checked = checkComment({ text: 'hi', name: '\u2066Ann\u2069\u200e' }, []);
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.name).toBe('Ann');
  });
});

describe('F10 a visitor name is shown as a visitor name', () => {
  it('the visitor page puts "visitor:" before every name, so "Codoptic" or "Tic" cannot pass for the owner', () => {
    expect(pageHtml()).toContain("'From the link · visitor: '+c.name");
  });
});
