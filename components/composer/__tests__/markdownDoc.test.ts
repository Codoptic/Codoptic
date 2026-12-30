import { describe, expect, it } from 'vitest';
import { docToMarkdown, markdownToDoc, type DocNode } from '../markdownDoc';

const roundTrip = (text: string) => docToMarkdown(markdownToDoc(text));
const text = (value: string, ...marks: string[]): DocNode => ({ type: 'text', text: value, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const p = (...content: DocNode[]): DocNode => ({ type: 'paragraph', ...(content.length ? { content } : {}) });
const doc = (...content: DocNode[]): DocNode => ({ type: 'doc', content });

describe('what is typed is what is sent', () => {
  for (const sample of [
    'hello',
    'a * b and snake_case_name and 2 ** 8',
    'line one\nline two\n\nline four',
    'use `npm test` then **ship**',
    '```ts\nconst a = 1;\n\n  indented();\n```',
    '> quoted\n> more\n\nafter the quote',
    '> quoted\n\n```mermaid\ngraph TD\n  A-->B\n```',
    '# not a heading once pasted\n* kept star\n10) kept',
    'an unclosed ```fence\nstays text',
    '[panel.tsx](src/panel.tsx) and /qa-tester',
  ]) {
    it(`keeps ${JSON.stringify(sample)}`, () => expect(roundTrip(sample)).toBe(sample));
  }
});

describe('pasted blocks', () => {
  it('shows a fence as a code block with its language, and a quote as a quote', () => {
    expect(markdownToDoc('```py\nx=1\n```').content).toEqual([{ type: 'codeBlock', attrs: { language: 'py' }, content: [{ type: 'text', text: 'x=1' }] }]);
    expect(markdownToDoc('> hi').content![0]!.type).toBe('blockquote');
  });
});

describe('what the editor makes', () => {
  it('writes lists, headings, marks and chips', () => {
    const made = doc(
      { type: 'heading', attrs: { level: 2 }, content: [text('Plan')] },
      { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p(text('first'))] }, { type: 'listItem', content: [p(text('second'))] }] },
      p(text('see '), { type: 'mention', attrs: { label: 'a.ts', path: 'src/a.ts' } }),
    );
    expect(docToMarkdown(made)).toBe('## Plan\n3. first\n4. second\n\nsee [a.ts](src/a.ts)');
  });

  it('keeps marks nested across runs, with spaces outside them', () => {
    expect(docToMarkdown(doc(p(text('run ', 'bold'), text('npm', 'bold', 'code'), text(' now ', 'bold'), text('please'))))).toBe('**run `npm` now** please');
  });

  it('drops the empty line kept after a block, and widens a fence that holds backticks', () => {
    expect(docToMarkdown(doc({ type: 'codeBlock', attrs: { language: null }, content: [text('```\nx')] }, p()))).toBe('````\n```\nx\n````');
  });
});

describe('mention chips in the sent message', () => {
  const chip = (label: string, path: string) => doc(p(text('see '), { type: 'mention', attrs: { label, path } }));

  it('writes a path with a space as a link that still reaches the file', () => {
    expect(docToMarkdown(chip('page.tsx', 'app/my dir/page.tsx'))).toBe('see [page.tsx](app/my%20dir/page.tsx)');
  });

  it('keeps a bracket in the label and a parenthesis in the path from ending the link early', () => {
    expect(docToMarkdown(chip('a]b', 'x)y.ts'))).toBe('see [a\\]b](x%29y.ts)');
  });
});
