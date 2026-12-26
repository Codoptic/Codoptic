import { describe, expect, it } from 'vitest';
import { withoutRepeats } from '../repeatedReply';

// A run spent nine minutes writing "OK calling edit_file now:" and calling nothing; each such reply brought on the next.
describe('a reply that only announces a call', () => {
  it('is cut where the announcing starts, whatever order its wordings come in', () => {
    const start = 'Both belong in InstrumentFields.\n\nLet me make all three edits:\n';
    const said = ['OK calling edit_file now:', 'Calling edit_file:', 'OK calling edit_file:', 'Calling edit_file:'];
    const reply = start + Array.from({ length: 20 }, (_, index) => `\n\n\n${said[(index * 3 + (index % 5)) % 4]}\n`).join('');
    const kept = withoutRepeats(reply);
    expect(kept?.startsWith(start.trimEnd())).toBe(true);
    expect(kept!.length).toBeLessThan(start.length + 40);
  });

  it('leaves code, lists and tables alone', () => {
    const code = Array.from({ length: 14 }, (_, index) => `  }\n  if (a${index}) {\n    b${index}();\n`).join('');
    const braces = `${'}\n'.repeat(4)}${');\n'.repeat(4)}${'],\n'.repeat(6)}`;
    const list = Array.from({ length: 30 }, (_, index) => `- step ${index}\n`).join('');
    for (const text of [code, braces, list]) expect(withoutRepeats(text)).toBeUndefined();
  });
});
