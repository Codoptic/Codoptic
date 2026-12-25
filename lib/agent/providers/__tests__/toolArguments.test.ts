import { describe, expect, it } from 'vitest';
import { hasBrokenToolArguments, parseToolArguments, safeParseJson } from '../openaiCompat';

describe('tool call arguments', () => {
  it('reads arguments with a trailing comma or a raw line break in a string', () => {
    expect(parseToolArguments('{"path":"a.ts","edits":[1,2,],}')).toEqual({ path: 'a.ts', edits: [1, 2] });
    expect(safeParseJson('{"content":"one\ntwo\tthree"}')).toEqual({ content: 'one\ntwo\tthree' });
    expect(hasBrokenToolArguments([{ name: 'read_file', argumentsText: '{"path":"a.ts",}' }])).toBe(false);
  });
  it('leaves text that only looks like a slip alone', () => {
    expect(parseToolArguments('{"content":"[1,]  \\", }",}')).toEqual({ content: '[1,]  ", }' });
  });
  it('never completes arguments that were cut off', () => {
    for (const cut of ['{"path":"a.ts"', '{"path":"a.t', '{"edits":[{"path":"a"},', '{"a":1,']) {
      expect(parseToolArguments(cut)).toBeUndefined();
      expect(hasBrokenToolArguments([{ name: 'edit_file', argumentsText: cut }])).toBe(true);
    }
  });
});
