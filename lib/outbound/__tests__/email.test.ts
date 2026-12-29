import { describe, expect, it } from 'vitest';
import { markdownHtml, markdownMail } from '../email';
import { plainText } from '../markdown';

const SAMPLE = [
  '# Result',
  'It is **done**, *mostly*, ~~not~~ with `npm test`.',
  '> Keep the old file.',
  '```ts\nconst a = 1 < 2 && "x";\n```',
  '- one\n- two\n  - nested',
  '3. three\n4. four',
  '[docs](https://example.com/a?b=1&c=2)',
  '| name | count |\n|:-----|------:|\n| a    |     1 |',
].join('\n\n');

describe('plain text part', () => {
  it('drops the Markdown marks and keeps every word, address and number', () => {
    const text = plainText(SAMPLE);
    expect(text).not.toMatch(/\*\*|`|^#|\]\(/m);
    expect(text).toContain('It is done, mostly, ~~not~~ with npm test.');
    expect(text).toContain('> Keep the old file.');
    expect(text).toContain('    const a = 1 < 2 && "x";');
    expect(text).toContain('- two\n  - nested');
    expect(text).toContain('3. three\n4. four');
    expect(text).toContain('docs (https://example.com/a?b=1&c=2)');
    expect(text).toContain('name | count');
  });

  it('leaves ordinary words exactly as they were', () => {
    for (const words of ['Moved it to 4pm.', 'first line\nsecond line', 'about ~5 to ~10 minutes, 2 * 3 * 4', 'a_snake_case name', 'Edit __init__.py and __main__ now', 'Tic says hello 😀']) {
      expect(plainText(words)).toBe(words);
    }
  });

  it('keeps a line that only looks like a link definition', () => {
    expect(plainText('[error]: ENOENT')).toContain('ENOENT');
    expect(markdownHtml('[error]: ENOENT')).toContain('ENOENT');
  });

  it('labels a Mermaid block and keeps its source', () => {
    const text = plainText('```mermaid\ngraph TD; A-->B;\n```');
    expect(text).toContain('Mermaid diagram (source)');
    expect(text).toContain('graph TD; A-->B;');
    const html = markdownHtml('```mermaid\ngraph TD; A-->B;\n```');
    expect(html).toContain('Mermaid diagram (source)');
    expect(html).toContain('graph TD; A--&#62;B;');
  });
});

describe('HTML part', () => {
  it('draws the Markdown with inline styles', () => {
    const html = markdownHtml(SAMPLE);
    expect(html).toContain('<strong>done</strong>');
    expect(html).toContain('<em>mostly</em>');
    expect(html).toContain('<del>not</del>');
    expect(html).toMatch(/<code style="[^"]*monospace[^"]*">npm test<\/code>/);
    expect(html).toMatch(/<pre style="[^"]*monospace[^"]*white-space:pre-wrap[^"]*">const a = 1 &#60; 2 &#38;&#38; &#34;x&#34;;<\/pre>/);
    expect(html).toMatch(/<blockquote style="[^"]*border-left:[^"]*">/);
    expect(html).toMatch(/<ul[\s\S]*<li[\s\S]*nested/);
    expect(html).toContain('<ol start="3"');
    expect(html).toContain('<a href="https://example.com/a?b=1&#38;c=2">docs</a>');
    expect(html).toMatch(/<td style="border:1px solid [^"]*text-align:right[^"]*">1<\/td>/);
    expect(html).toMatch(/<h[1-6] style=/);
    expect(html).not.toMatch(/\sclass=|<style/);
  });

  it('escapes raw HTML instead of passing it through', () => {
    for (const hostile of ['<script>alert(1)</script>', 'a <img src=x onerror=alert(1)> b', '<a href="javascript:alert(1)">x</a>', '<!-- note -->', '| <b>cell</b> |\n|---|\n| <iframe> |', '```"><script>\ncode\n```', '[x](https://a.test/"><script>)']) {
      const html = markdownHtml(hostile);
      expect(html).not.toMatch(/<script|<img|<iframe|<b>|<!--|<a href="javascript/i);
    }
    // An allowed tag is drawn by its words, so the words survive without the tag.
    expect(markdownHtml('a <b>bold</b>')).toContain('a bold');
    expect(markdownHtml('a <T>bold</T>')).toContain('&#60;T&#62;bold&#60;/T&#62;');
  });

  it('links only http, https and mailto', () => {
    expect(markdownHtml('[a](http://x.test)')).toContain('<a href="http://x.test/">');
    expect(markdownHtml('[m](mailto:a@b.test)')).toContain('<a href="mailto:a@b.test">');
    for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'vbscript:x', '//evil.test', '/relative', 'tg://user?id=1', 'java&#x0A;script:alert(1)']) {
      for (const written of [`[go](${url})`, `[go][r]\n\n[r]: ${url}`, `<${url}>`]) expect(markdownHtml(written)).not.toContain('<a ');
    }
    expect(markdownHtml('[go](javascript:alert)')).toContain('go (javascript:alert)');
  });

  it('never loads an image: the alt text is shown', () => {
    const html = markdownHtml('![a chart](https://tracker.test/p.gif) ![r][i]\n\n[i]: https://tracker.test/q.gif');
    expect(html).not.toMatch(/<img|tracker\.test/);
    expect(html).toContain('a chart');
    expect(plainText('![a chart](https://tracker.test/p.gif)')).toBe('[image: a chart]');
  });

  it('gives a whole page with both parts, and survives very deep nesting', () => {
    const mail = markdownMail('**hi**');
    expect(mail.text).toBe('hi');
    expect(mail.html).toMatch(/^<!doctype html>[\s\S]*<strong>hi<\/strong>[\s\S]*<\/html>$/);
    const deep = `${'> '.repeat(20_000)}bottom`;
    expect(markdownMail(deep).text).toContain('bottom');
    expect(markdownMail(deep).html).toContain('bottom');
  });
});
