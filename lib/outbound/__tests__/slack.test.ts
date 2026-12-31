import { describe, expect, it } from 'vitest';
import { escapeSlack, slackBlocks, slackLiteral, slackText, splitSlack, SLACK_PIECE_LIMIT } from '../slack';

describe('Slack mrkdwn', () => {
  it('escapes only the three characters Slack reads as markup', () => {
    expect(escapeSlack('a & b <c> "d"')).toBe('a &amp; b &lt;c&gt; "d"');
  });

  it('turns headings, emphasis, strike and code into mrkdwn', () => {
    const out = slackText('# Plan\n\nSome **bold**, *soft*, ~~gone~~ and `x < y`.');
    expect(out).toBe('*Plan*\n\nSome *bold*, _soft_, ~gone~ and `x &lt; y`.');
  });

  it('writes links as Slack links and uses the link words and the normalised address', () => {
    expect(slackText('[Docs](https://example.com/a)')).toBe('<https://example.com/a|Docs>');
    expect(slackText('[https://example.com](https://example.com)')).toBe('<https://example.com/|https://example.com>');
  });

  it('percent-encodes |, < and > in a link address, so the address cannot end the link early', () => {
    const text = slackText('[docs](https://a.example/x|y|docs?q=<tag>)');
    // One link: the address has no bare | or < or >, and the label is the words only.
    expect(text).toBe('<https://a.example/x%7Cy%7Cdocs?q=%3Ctag%3E|docs>');
    expect(text.match(/\|/g)).toHaveLength(1);
  });

  it('keeps a | or > in the label as words, with > escaped and the address intact', () => {
    expect(slackText('[a|b > c](https://a.example/x)')).toBe('<https://a.example/x|a|b &gt; c>');
  });

  it('keeps code and mermaid as fenced blocks, escaped', () => {
    expect(slackText('```\nif (a < b) run()\n```')).toBe('```\nif (a &lt; b) run()\n```');
    expect(slackText('```mermaid\ngraph TD; A-->B\n```')).toContain('```\ngraph TD; A--&gt;B\n```');
  });

  it('writes lists with bullets and numbers', () => {
    expect(slackText('- one\n- two')).toBe('• one\n• two');
    expect(slackText('1. first\n2. second')).toBe('1. first\n2. second');
  });

  it('writes nested list items on consecutive lines, with no blank line between them', () => {
    expect(slackText('- one\n  - two\n    - three\n- four')).toBe('• one\n  • two\n    • three\n• four');
  });

  it('indents a second paragraph of a numbered item under the item text', () => {
    expect(slackText('1. first\n\n2. second\n\n   para under two\n\n3. third')).toBe('1. first\n\n2. second\n   para under two\n\n3. third');
  });

  it('shows a literal block exactly, with no Markdown read from it', () => {
    expect(slackLiteral('Waiting for your yes:', 'rm **/*.log')).toBe('*Waiting for your yes:*\n```\nrm **/*.log\n```');
  });
});

describe('splitting a long reply', () => {
  it('leaves a short reply in one piece', () => {
    expect(splitSlack('hello')).toEqual(['hello']);
  });

  it('cuts at blank lines and keeps every piece under the limit', () => {
    const text = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} ${'word '.repeat(30)}`).join('\n\n');
    const pieces = splitSlack(text, 1000);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((piece) => piece.length <= 1000)).toBe(true);
    expect(pieces.join('\n\n').replace(/\s+/g, ' ')).toBe(text.replace(/\s+/g, ' '));
  });

  it('closes and reopens a code block that is cut, so each piece renders', () => {
    const code = Array.from({ length: 120 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n');
    const pieces = splitSlack(`intro\n\n\`\`\`\n${code}\n\`\`\``, 600);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      const fences = piece.split('\n').filter((line) => line.startsWith('```')).length;
      expect(fences % 2).toBe(0);
      expect(piece.length).toBeLessThanOrEqual(600);
    }
  });

  it('uses the default limit well under Slack’s text limit', () => {
    expect(SLACK_PIECE_LIMIT).toBeLessThanOrEqual(4000);
    expect(splitSlack('a'.repeat(SLACK_PIECE_LIMIT * 2 + 5)).length).toBe(3);
  });
});

describe('the same text rules as the other channels', () => {
  it('draws the allow-listed HTML tags as Slack markup, and keeps other tags as typed', () => {
    expect(slackText('<b>Bold</b> and <i>soft</i> and <u>under</u>')).toBe('*Bold* and _soft_ and under');
    expect(slackText('Press <kbd>Ctrl</kbd> then <sub>2</sub>')).toBe('Press `Ctrl` then 2');
    expect(slackText('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('keeps a star between words as typed', () => {
    expect(slackText('a * b and 3*4')).toBe('a * b and 3*4');
  });

  it('writes a details block as its summary in bold, then its body', () => {
    expect(slackText('<details><summary>More</summary>\n\nThe body.\n\n</details>')).toBe('*More*\n\nThe body.');
  });
});

describe('Slack table blocks', () => {
  const table = (rows: number, columns: number) => Array.from({ length: rows }, (_, r) => `| ${Array.from({ length: columns }, (_, c) => `r${r}c${c}`).join(' | ')} |`).join('\n');
  const head = (columns: number) => `| ${Array.from({ length: columns }, (_, c) => `H${c}`).join(' | ')} |\n|${'---|'.repeat(columns)}`;

  it('sends a small table as a native table block, with the words before it as a section', () => {
    const blocks = slackBlocks('Intro *here*\n\n| Name | Qty |\n|---|---|\n| Ana & Co | 2 |') as Array<Record<string, unknown>>;
    expect(blocks).toEqual([
      { type: 'section', text: { type: 'mrkdwn', text: 'Intro _here_' } },
      { type: 'table', rows: [
        [{ type: 'raw_text', text: 'Name' }, { type: 'raw_text', text: 'Qty' }],
        [{ type: 'raw_text', text: 'Ana & Co' }, { type: 'raw_text', text: '2' }],
      ] },
    ]);
  });

  it('keeps the table as a code block when there is no table, or it is beyond Slack limits', () => {
    expect(slackBlocks('no table here')).toBeNull();
    // A header and 100 rows is 101 rows, one more than Slack takes.
    expect(slackBlocks(`${head(2)}\n${table(100, 2)}`)).toBeNull();
    expect(slackBlocks(`${head(21)}\n${table(1, 21)}`)).toBeNull();
  });
});

describe('Slack, the audit rows', () => {
  const words = (text: string) => text.replace(/\u200B/g, '');
  const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

  it('keeps escaped marks as text, not formatting', () => {
    const out = slackText('literal \\*star\\* and \\_no\\_');
    expect(words(out)).toBe('literal *star* and _no_');
    expect(out).not.toContain('*star*');
  });

  it('does not read a tilde used as "about" as a strike', () => {
    const out = slackText('about ~5 minutes and ~gone~');
    expect(words(out)).toBe('about ~5 minutes and ~gone~');
    expect(out).toContain('\u200B~5');
  });

  it('keeps bold out of a heading', () => {
    expect(slackText('# **Bold** title')).toBe('*Bold title*');
  });

  it('shows code with a backtick in it as text, not as a broken span', () => {
    expect(words(slackText('Use ``a`b`` ok'))).toBe('Use a`b ok');
  });

  it('keeps a code block that holds a fence from closing early', () => {
    const out = slackText('````\nbefore\n```\ninside\n```\nafter\n````');
    expect(out).toContain('inside');
    expect(out).toContain('after');
    // One block: it opens before the first line and closes after the last.
    expect(out.split('```').length - 1).toBe(2);
    expect(out.indexOf('```')).toBeLessThan(out.indexOf('inside'));
    expect(out.lastIndexOf('```')).toBeGreaterThan(out.indexOf('after'));
  });

  it('shows the state of a task list item', () => {
    expect(slackText('- [x] done\n- [ ] open')).toBe('☑ done\n☐ open');
  });

  it('keeps the body of a details block', () => {
    const out = slackText('<details><summary>More</summary>hidden body</details>');
    expect(out).toContain('More');
    expect(out).toContain('hidden body');
  });

  it('separates the summary of an inline details block from its body', () => {
    const out = slackText('Open <details><summary>More</summary>hidden body</details> now');
    expect(out).not.toContain('Morehidden');
    expect(out).toContain('hidden body');
  });

  it('never cuts an emoji in two when a line is cut', () => {
    const pieces = splitSlack('a'.repeat(3499) + '😀'.repeat(3));
    expect(pieces.join('')).toBe('a'.repeat(3499) + '😀'.repeat(3));
    for (const piece of pieces) expect(loneSurrogate.test(piece)).toBe(false);
  });

  it('keeps every piece within the limit, fences included', () => {
    const code = `\`\`\`\n${'line of code here\n'.repeat(400)}\`\`\``;
    const pieces = splitSlack(code);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(SLACK_PIECE_LIMIT);
  });
});

describe('code inside a key tag', () => {
  it('shows a kbd around code as one code span, not double backticks', () => {
    expect(slackText('Press <kbd>`x`</kbd> now')).toBe('Press `x` now');
  });
});

describe('code and links that hold markup characters', () => {
  it('writes an ampersand in a link address as an entity, so an entity-like part stays as typed', () => {
    expect(slackText('[t](https://e.test/?q=a&amp;lt;b)')).toBe('<https://e.test/?q=a&amp;lt;b|t>');
  });
});

describe('a code block that holds three backticks', () => {
  const sample = '````\nbefore\n```\ninside\n```\nafter\n````\n\nDone `ok` and *bold*';

  it('stays one code block to its end, and the words after it still read', () => {
    const out = slackText(sample);
    const inner = '`\u200B`\u200B`';
    expect(out.split('\n').slice(0, 7)).toEqual(['```', 'before', inner, 'inside', inner, 'after', '```']);
    expect(out.match(/```/g)).toHaveLength(2);
    expect(out).toContain('Done `ok`');
  });

  it('shows a literal block that holds three backticks in a real code block, exactly as written', () => {
    const out = slackLiteral('Run:', 'echo ```x```');
    expect(out.split('\n')[0]).toBe('*Run:*');
    expect(out.split('\n')[1]).toBe('```');
    expect(out.split('\n').at(-1)).toBe('```');
    expect(out.match(/```/g)).toHaveLength(2);
    expect(out).toContain('echo ');
  });
});
