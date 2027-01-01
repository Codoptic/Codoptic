import { describe, expect, it } from 'vitest';
import { readableArgs } from '../readableArgs';

describe('the arguments a person reads before allowing a card’s call', () => {
  it('leaves nothing out, and puts the short ones above a long text', () => {
    const shown = readableArgs({ body: 'x'.repeat(5_000), bcc: 'someone@example.invalid' });
    expect(shown).toContain('x'.repeat(5_000));
    expect(shown.indexOf('bcc: someone@example.invalid')).toBeLessThan(shown.indexOf('body: '));
    expect(shown).toMatch(/^2 arguments, long: scroll to read all of it\./);
  });

  it('a line break inside a value can’t pass for another argument', () => {
    expect(readableArgs({ note: 'hello\nto: a@example.invalid', to: 'b@example.invalid' }).split('\n').filter((line) => /^to: /.test(line))).toEqual(['to: b@example.invalid']);
    expect(readableArgs({ 'note\nto': 'x' })).toBe('note to: x');
  });

  it('spells out marks that can’t be seen', () => {
    expect(readableArgs({ file: 'report\u202Efdp.exe', to: 'a\u200Bb' })).toBe('file: report[U+202E]fdp.exe\nto: a[U+200B]b');
  });

  it('keeps ordinary text as it is', () => {
    expect(readableArgs({ name: 'Ánh', count: 2, tags: ['a'] })).toBe('name: Ánh\ncount: 2\ntags: ["a"]');
    expect(readableArgs({})).toBe('No arguments.');
  });
});
