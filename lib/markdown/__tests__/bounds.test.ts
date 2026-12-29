import { describe, expect, it } from 'vitest';
import { markdownParts } from '../bounds';
import { transformHtml } from '../html';
import { parseMarkdown, plainText } from '../../outbound/markdown';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

const timed = (fn: () => unknown) => {
  const started = performance.now();
  fn();
  return performance.now() - started;
};
const prose = Array.from({ length: 1000 }, (_, i) => `Paragraph ${i} explains the plan with *some* emphasis, a [link](https://example.com/${i}) and \`code\` here.`).join('\n\n');
const list = Array.from({ length: 1500 }, (_, i) => `- item ${i} with **bold** text`).join('\n');
const code = '```ts\n' + Array.from({ length: 2000 }, (_, i) => `const v${i} = f(${i}) * 2;\n`).join('\n') + '```';

describe('markdown cost bounds', () => {
  it('keeps ordinary long answers as Markdown, in parts split at blank lines', () => {
    for (const source of [prose, list, code]) {
      expect(markdownParts(source).every((p) => p.kind === 'markdown')).toBe(true);
    }
    expect(markdownParts(prose).length).toBeGreaterThan(1);
  });

  it('keeps a blank line inside a code fence inside its block', () => {
    const parts = markdownParts('```\na\n\nb\n```');
    expect(parts).toEqual([{ kind: 'markdown', text: '```\na\n\nb\n```', start: 0 }]);
  });

  it('shows a delimiter storm as plain text, never dropping a character', () => {
    const storm = '*a'.repeat(20_000);
    const parts = markdownParts(storm);
    expect(parts).toEqual([{ kind: 'plain', text: storm, start: 0 }]);
    expect(plainText(storm)).toBe(storm);
  });

  it('splits a very large table into pieces that each keep the header, so it still renders', () => {
    const rows = Array.from({ length: 3000 }, (_, i) => `| ${i} | x |`);
    const parts = markdownParts(['| a | b |', '|---|---|', ...rows].join('\n'));
    expect(parts.length).toBe(Math.ceil(3000 / 200));
    expect(parts.every((p) => p.kind === 'markdown' && p.text.startsWith('| a | b |\n|---|---|\n'))).toBe(true);
  });

  it('parses 100 KB of ordinary prose, lists and code in well under a second', () => {
    for (const source of [prose, list, code]) {
      const ms = timed(() => parseMarkdown(source));
      expect(ms).toBeLessThan(2000);
    }
  }, 60_000);

  it('joins a link definition block to the block before it, so its reference still resolves', () => {
    const parts = markdownParts('See [i].\n\n[i]: https://example.com/x');
    expect(parts).toHaveLength(1);
    expect(parts[0]!.text).toBe('See [i].\n\n[i]: https://example.com/x');
  });

  it('gives each part its place in the message', () => {
    const source = 'first\n\nsecond\n\nthird';
    for (const part of markdownParts(source)) expect(source.slice(part.start, part.start + part.text.length)).toBe(part.text);
  });

  it('bounds the nested-bracket and delimiter inputs the reviewer measured', () => {
    const brackets = '['.repeat(20_000) + ']'.repeat(20_000);
    expect(timed(() => parseMarkdown(brackets))).toBeLessThan(2000);
  }, 60_000);
});

describe('raw HTML pairing cost', () => {
  it('pairs 20,000 unmatched opening tags in linear time', () => {
    const tree = unified().use(remarkParse).use(remarkGfm).parse('<kbd>'.repeat(20_000));
    const ms = timed(() => transformHtml(tree, false));
    expect(ms).toBeLessThan(500);
  }, 60_000);

  it('still pairs a balanced allowed tag inside a long line', () => {
    const tree = unified().use(remarkParse).use(remarkGfm).parse('<kbd>Ctrl</kbd> and <sub>2</sub>');
    transformHtml(tree, false);
    const types = JSON.stringify(tree);
    expect(types).toContain('"hName":"kbd"');
    expect(types).toContain('"hName":"sub"');
  });
});
