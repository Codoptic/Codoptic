import { describe, expect, it } from 'vitest';
import { docToMarkdown, markdownToDoc } from '../markdownDoc';

/** What is typed, pasted and sent must be the same words: each case goes in as Markdown and comes out unchanged. */
const cases: Array<[string, string]> = [
  ['stars between digits', '2*3*4'],
  ['snake_case and a dollar path', 'snake_case and $PATH and run `$PATH`'],
  ['angle brackets', 'Array<string> and <T> and <div>b</div>'],
  ['bold and inline code', '**bold** and `code`'],
  ['a bullet list', '- one\n- two'],
  ['a block quote', '> quoted line'],
  ['a fenced block with a language', '```ts\nconst a = 1;\n```'],
  ['a fenced Mermaid block', '```mermaid\nflowchart TD\n  A --> B\n```'],
  ['two typed lines', 'line one\nline two'],
  ['a link', 'see [the site](https://example.com)'],
  ['a heading typed as text', '# not a heading in a paste'],
  ['right-to-left and CJK', 'مرحبا 中文字符测试'],
  ['an emoji', 'ship 🚀 now'],
];

describe('composer round trip: what is sent equals what was typed', () => {
  it.each(cases)('keeps %s', (_, text) => {
    expect(docToMarkdown(markdownToDoc(text))).toBe(text);
  });

  it('keeps an undo-safe copy: converting twice gives the same text', () => {
    for (const [, text] of cases) {
      const once = docToMarkdown(markdownToDoc(text));
      expect(docToMarkdown(markdownToDoc(once))).toBe(once);
    }
  });
});
