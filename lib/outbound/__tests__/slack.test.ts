import { describe, expect, it } from 'vitest';
import { escapeSlack, slackLiteral, slackText, splitSlack, SLACK_PIECE_LIMIT } from '../slack';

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
