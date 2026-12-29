import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownRenderer } from '../MarkdownRenderer';

vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), render: vi.fn() } }));

/** One table of cases for the shared in-app renderer, checked on the HTML it draws. */
const html = (markdown: string, asTyped = false) => renderToStaticMarkup(<MarkdownRenderer markdown={markdown} asTyped={asTyped} />);

describe('in-app Markdown, case by case', () => {
  it.each([
    ['a heading', '## Plan', '<h2'],
    ['bold and italic', '**bold** and *it*', '<strong>bold</strong>'],
    ['a strike-through', '~~gone~~', '<del'],
    ['a numbered list that starts at 3', '3. three\n4. four', '<ol start="3"'],
    ['a task list', '- [x] done', 'type="checkbox"'],
    ['a block quote', '> quoted', '<blockquote'],
    ['an inline code span', 'use `npm test` now', '<code'],
    ['a fenced block with a language', '```ts\nconst a = 1;\n```', 'language-ts'],
    ['a table inside a scroll box', '| a | b |\n|---|---|\n| 1 | 2 |', 'overflow-x-auto'],
    ['a safe web link', '[site](https://example.com)', 'href="https://example.com"'],
    ['an emoji', 'ship it 🚀', '🚀'],
    ['right-to-left text', 'مرحبا بالعالم', 'مرحبا بالعالم'],
    ['CJK text', '中文字符测试', '中文字符测试'],
    ['snake_case', 'call snake_case_name', 'snake_case_name'],
    ['a dollar sign path', 'run $PATH now', '$PATH'],
    ['stars between digits', '2*3*4', '2*3*4'],
  ])('draws %s', (_, markdown, expected) => {
    expect(html(markdown)).toContain(expected);
  });

  it('never italicises stars between words', () => {
    expect(html('2*3*4')).not.toContain('<em>');
  });

  it('shows a single tilde as typed, not as a strike', () => {
    expect(html('about ~5 and ~10')).not.toContain('<del');
  });

  it('never makes an element from raw HTML, and shows it as characters', () => {
    const out = html('a <T> and <div>b</div> and <script>x()</script>');
    expect(out).toContain('&lt;T&gt;');
    expect(out).toContain('&lt;div&gt;');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('<div>b');
  });

  it.each([
    ['<kbd>Ctrl</kbd>', '<kbd>Ctrl</kbd>'],
    ['H<sub>2</sub>O and x<sup>2</sup>', 'H<sub>2</sub>O'],
    ['<mark>hit</mark> <u>under</u> <s>old</s> <b>bold</b> <i>it</i>', '<mark>hit</mark>'],
    ['<details><summary>More</summary>\n\nHidden words\n\n</details>', '<summary>More</summary>'],
  ])('draws the allowed tags of %s as elements, without attributes', (markdown, expected) => {
    expect(html(markdown)).toContain(expected);
  });

  it('keeps an allowed tag with attributes, or with no closing tag, as characters', () => {
    const out = html('<kbd onclick="x()">a</kbd> and <kbd>unclosed while streaming');
    // Shown as characters: no element with that attribute is made.
    expect(out).not.toMatch(/<kbd[ >]/);
    expect(out).toContain('&lt;kbd onclick=');
    expect(out).toContain('&lt;kbd&gt;unclosed while streaming');
  });

  it('turns a line break tag into a line break and shows other tags as text', () => {
    const out = html('one<br>two');
    expect(out).toContain('<br');
    expect(out).not.toContain('&lt;br');
  });

  it('keeps the lines a person typed, as separate lines', () => {
    expect(html('line one\nline two', true)).toContain('<br');
  });

  it('keeps the lines of a model answer as one paragraph, as Markdown does', () => {
    expect(html('line one\nline two')).not.toContain('<br');
  });

  it('drops a link to a script address, keeping its words', () => {
    const out = html('[bad](javascript:alert(1))');
    expect(out).toContain('bad');
    expect(out).not.toContain('javascript:');
  });

  it('lets a very long unbroken word wrap inside the page', () => {
    expect(html('x'.repeat(200))).toContain('break-words');
  });

  it('draws an unfinished Mermaid fence as a waiting box, not a broken one', () => {
    const out = html('```mermaid\nflowchart TD\n  A --> B');
    expect(out).toContain('Rendering diagram');
  });
});
