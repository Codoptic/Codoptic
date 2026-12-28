import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { withoutExactRepeats, withoutRepeats } from '../repeatedReply';

// A run spent nine minutes writing "OK calling edit_file now:" and calling nothing; each such reply brought on the next.
describe('a reply that only announces a call', () => {
  it('sees the same sentence said over and over with no line break between', () => {
    const loop = 'I will look at the log.\n' + 'Let me read /tmp/gsv.out head.'.repeat(30);
    expect(withoutRepeats(loop)).toBe('I will look at the log.\nLet me read /tmp/gsv.out head.');
    // Names with a dot before a capital are not sentences, and do not repeat.
    expect(withoutRepeats(Array.from({ length: 40 }, (_, i) => `React.Fragment number ${i} holds item.Name${i} and more.`).join(' '))).toBeUndefined();
  });

  it('is cut where the announcing starts, whatever order its wordings come in', () => {
    const start = 'Both belong in InstrumentFields.\n\nLet me make all three edits:\n';
    const said = ['OK calling edit_file now:', 'Calling edit_file:', 'OK calling edit_file:', 'Calling edit_file:'];
    const reply = start + Array.from({ length: 20 }, (_, index) => `\n\n\n${said[(index * 3 + (index % 5)) % 4]}\n`).join('');
    const kept = withoutRepeats(reply);
    expect(kept?.startsWith(start.trimEnd())).toBe(true);
    expect(kept!.length).toBeLessThan(start.length + 40);
  });

  // Fifteen wordings of the same announcement: the rule that counted wordings let it run to the limit.
  it('is cut however many ways it is worded', () => {
    const start = 'The helper is fixed.\n\n';
    const said = ['Let me call run_command:', 'OK:', "I'll make the tool call:", 'Calling run_command:', 'OK enough:', "I'll call run_command now:", 'Let me call the tool:', 'I need to call run_command now:', 'Let me just make the call:', "OK I'll call run_command:", 'Let me just call run_command:', 'OK calling run_command now:', 'Calling run_command now:', "I'll call the tool:", 'OK I need to make the call:'];
    const kept = withoutRepeats(start + [...said, ...said].join('\n\n\n\n') + '\n');
    expect(kept).toBe('The helper is fixed.\n\nLet me call run_command:');
  });

  it('leaves code, lists and tables alone', () => {
    const code = Array.from({ length: 14 }, (_, index) => `  }\n  if (a${index}) {\n    b${index}();\n`).join('');
    const braces = `${'}\n'.repeat(4)}${');\n'.repeat(4)}${'],\n'.repeat(6)}`;
    const list = Array.from({ length: 30 }, (_, index) => `- step ${index}\n`).join('');
    const notes = Array.from({ length: 24 }, (_, index) => `- C${index % 5} at ${index * 0.25} for 0.25 (until ${index * 0.25 + 0.25})\n`).join('');
    for (const text of [code, braces, list, notes]) expect(withoutRepeats(text)).toBeUndefined();
  });

  it('cuts an exact copy of one line, and leaves a real barrel of similar lines', () => {
    expect(withoutExactRepeats('start\n' + 'const line = 1;\n'.repeat(30))).toBe('start\nconst line = 1;');
    const barrel = readFileSync(path.join(process.cwd(), 'lib/code-space/runtime/index.ts'), 'utf8');
    const text = barrel.endsWith('\n') ? barrel : `${barrel}\n`;
    expect(withoutExactRepeats(text)).toBeUndefined();
    expect(withoutRepeats(text)).toBeDefined();
  });
});
