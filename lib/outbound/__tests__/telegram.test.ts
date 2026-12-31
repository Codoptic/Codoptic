import { describe, expect, it } from 'vitest';
import { literalBlock, splitFormatted, telegramMessage, withoutFormatting, type Formatted, type TelegramEntity } from '../telegram';

/** The words each entity covers. */
const covered = (message: Formatted, type: TelegramEntity['type']) =>
  message.entities.filter((entity) => entity.type === type).map((entity) => message.text.slice(entity.offset, entity.offset + entity.length));

/** Telegram's own rules: inside the text, never crossing, and nothing inside code. */
function assertValid(message: Formatted) {
  for (const a of message.entities) {
    expect(a.offset).toBeGreaterThanOrEqual(0);
    expect(a.length).toBeGreaterThan(0);
    expect(a.offset + a.length).toBeLessThanOrEqual(message.text.length);
    for (const b of message.entities) {
      const crosses = a.offset < b.offset && b.offset < a.offset + a.length && a.offset + a.length < b.offset + b.length;
      expect(crosses).toBe(false);
      const inside = a !== b && b.offset >= a.offset && b.offset + b.length <= a.offset + a.length;
      if (inside) {
        expect(['pre', 'code']).not.toContain(a.type);
        if (b.type === 'pre' || b.type === 'code') expect(a.type).toBe('blockquote');
      }
    }
  }
}

describe('Markdown as Telegram entities', () => {
  it('covers the styles asked for, with offsets in UTF-16 units', () => {
    const message = telegramMessage(['😀 # not a heading', '## Title', '**bold** *italic* ~~gone~~ `x < y` [docs](https://example.com/a)', '> quoted', '```py\nprint("<&>")\n```', '- a\n- b\n  1. c'].join('\n\n'));
    expect(covered(message, 'bold')).toEqual(['Title', 'bold']);
    expect(covered(message, 'italic')).toEqual(['italic']);
    expect(covered(message, 'strikethrough')).toEqual(['gone']);
    expect(covered(message, 'code')).toEqual(['x < y']);
    expect(covered(message, 'blockquote')).toEqual(['quoted']);
    expect(covered(message, 'pre')).toEqual(['print("<&>")']);
    expect(message.entities.find((entity) => entity.type === 'pre')).toMatchObject({ language: 'py' });
    expect(message.entities.find((entity) => entity.type === 'text_link')).toMatchObject({ url: 'https://example.com/a' });
    expect(covered(message, 'text_link')).toEqual(['docs']);
    expect(message.text).toContain('• a\n• b\n  1. c');
    expect(message.text).not.toMatch(/\*\*|~~|`|^> |\]\(/m);
    assertValid(message);
  });

  it('draws an allowed tag such as <b> as its words, and keeps other tags as typed', () => {
    expect(withoutFormatting(telegramMessage('<b>bold</b> and <kbd>Ctrl</kbd>'))).toBe('bold and Ctrl');
  });

  it('needs no escaping: markup in the words stays words', () => {
    // Tags off the allow-list stay as typed. An allowed one such as <b> is drawn by its words alone (see the case below).
    const words = '<T>not bold</T> & <a href="x">y</a> 1 < 2';
    const message = telegramMessage(words);
    expect(message.text).toBe(words);
    expect(message.entities).toEqual([]);
  });

  it('draws a table as a monospace block, and labels Mermaid', () => {
    const table = telegramMessage('| name | n |\n|---|--:|\n| **a** | 10 |');
    expect(covered(table, 'pre')).toEqual(['name |  n\n-----|---\na    | 10']);
    expect(covered(table, 'bold')).toEqual([]);
    const diagram = telegramMessage('```mermaid\ngraph TD; A-->B;\n```');
    expect(diagram.text).toContain('Mermaid diagram (source)');
    expect(covered(diagram, 'pre')).toEqual(['graph TD; A-->B;']);
  });

  it('keeps bold off code, and code out of link text, as Telegram requires', () => {
    const message = telegramMessage('## Run `npm test` now\n\n**see [`file`](https://x.test/f) and `y`**');
    assertValid(message);
    expect(covered(message, 'code')).toEqual(['npm test', 'y']);
    expect(covered(message, 'text_link')).toEqual(['file']);
  });

  it('only makes links of web addresses, and shows the others in words', () => {
    for (const url of ['javascript:alert(1)', 'tg://user?id=1', 'file:///etc/passwd', 'http://localhost:3000/x', '/relative']) {
      const message = telegramMessage(`[go](${url})`);
      expect(message.entities).toEqual([]);
      expect(message.text).toBe(`go (${url})`);
    }
    expect(telegramMessage('[Ann](mailto:ann@example.com)').text).toBe('Ann (ann@example.com)');
    expect(telegramMessage('![chart](https://t.test/p.png)')).toEqual({ text: '[image: chart]', entities: [] });
  });

  it('keeps a preview to approve exactly as written, in a block', () => {
    const preview = 'rm -rf **/*.log\n# `quoted`';
    const message = literalBlock('Waiting for your yes:', preview);
    expect(message.text).toBe(`Waiting for your yes:\n${preview}`);
    expect(covered(message, 'pre')).toEqual([preview]);
  });
});

describe('splitting', () => {
  const sizeOf = (piece: Formatted) => Array.from(piece.text).length;
  const squash = (text: string) => text.replace(/\s+/g, '');

  it('moves a whole code block to the next piece rather than cutting it', () => {
    const code = Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n');
    const message = telegramMessage(`${'word '.repeat(750)}\n\n\`\`\`js\n${code}\n\`\`\``);
    const pieces = splitFormatted(message);
    expect(pieces).toHaveLength(2);
    expect(covered(pieces[1]!, 'pre')).toEqual([code]);
    for (const piece of pieces) { expect(sizeOf(piece)).toBeLessThanOrEqual(4096); assertValid(piece); }
  });

  it('cuts a block longer than one message between lines, and opens it again with its language', () => {
    const code = Array.from({ length: 900 }, (_, i) => `const value${i} = ${i};`).join('\n');
    const pieces = splitFormatted(telegramMessage(`\`\`\`ts\n${code}\n\`\`\``));
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(sizeOf(piece)).toBeLessThanOrEqual(4096);
      expect(piece.entities).toEqual([{ type: 'pre', offset: 0, length: piece.text.length, language: 'ts' }]);
    }
    expect(pieces.map((piece) => piece.text).join('\n')).toBe(code);
  });

  it('carries a style over the cut, and keeps a link whole', () => {
    const bold = splitFormatted(telegramMessage(`**${'bold words '.repeat(800).trim()}**`));
    expect(bold.length).toBeGreaterThan(1);
    for (const piece of bold) { expect(covered(piece, 'bold')).toEqual([piece.text]); assertValid(piece); }
    const link = splitFormatted(telegramMessage(`${'a'.repeat(4090)} [the long link text](https://x.test/)`));
    expect(link).toHaveLength(2);
    expect(covered(link[1]!, 'text_link')).toEqual(['the long link text']);
  });

  it('respects the caption limit of 1024, never halves an emoji, and loses no words', () => {
    const source = `${'😀'.repeat(1500)}\n\n**end** ${'tail '.repeat(400)}`;
    const pieces = splitFormatted(telegramMessage(source), 1024);
    for (const piece of pieces) {
      expect(sizeOf(piece)).toBeLessThanOrEqual(1024);
      expect(piece.text).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff]$/);
      assertValid(piece);
    }
    expect(squash(pieces.map((piece) => piece.text).join(''))).toBe(squash(telegramMessage(source).text));
  });

  it('starts a new message before Telegram would drop entities past 100', () => {
    const pieces = splitFormatted(telegramMessage(Array.from({ length: 250 }, (_, i) => `\`c${i}\``).join(' ')));
    expect(pieces).toHaveLength(3);
    for (const piece of pieces) expect(piece.entities.length).toBeLessThanOrEqual(100);
  });

  it('writes link addresses out when the formatting has to be dropped', () => {
    expect(withoutFormatting(telegramMessage('**see** [docs](https://x.test/a) and [more](https://x.test/b).'))).toBe('see docs (https://x.test/a) and more (https://x.test/b).');
  });
});

describe('task list items in Telegram', () => {
  it('shows the box in place of the bullet', () => {
    expect(telegramMessage('- [x] done').text).toBe('☑ done');
    expect(telegramMessage('- [ ] open').text).toBe('☐ open');
    expect(telegramMessage('1. [ ] step').text).toBe('1. ☐ step');
  });
});

describe('lists inside a quote on Telegram', () => {
  it('keeps the items of a list in a quote on one line each, when a list follows it in the same quote', () => {
    const message = telegramMessage('> intro line\n>\n> - one\n> - two\n>\n> 1. first ordered');
    expect(message.text).toBe('intro line\n\n• one\n• two\n\n1. first ordered');
  });

  it('keeps the blank line between items that the source has, inside a quote', () => {
    const message = telegramMessage('> - one\n>\n> - two');
    expect(message.text).toBe('• one\n\n• two');
  });

  it('leaves an ordinary list and a list after a paragraph as they were', () => {
    expect(telegramMessage('- one\n- two\n\n1. x').text).toBe('• one\n• two\n\n1. x');
    expect(telegramMessage('> Items:\n> - one\n> - two\n> - three').text).toBe('Items:\n\n• one\n• two\n• three');
  });
});
