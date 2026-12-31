// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { splitWhatsApp, toWhatsApp, WHATSAPP_PIECE } from '../channels/whatsappFormat';

describe('toWhatsApp', () => {
  it('turns Markdown marks into WhatsApp marks', () => {
    expect(toWhatsApp('**Bold** and *italic* and ~~gone~~ and `code`')).toBe('*Bold* and _italic_ and ~gone~ and `code`');
  });

  it('turns a heading into bold and keeps a link’s address in brackets', () => {
    expect(toWhatsApp('## Today\nSee [the page](https://example.com/a).')).toBe('*Today*\nSee the page (https://example.com/a).');
  });

  it('leaves fenced code exactly as written, and a bullet alone', () => {
    const reply = '* item one\n```\n**not bold** *not italic*\n```';
    expect(toWhatsApp(reply)).toBe('* item one\n```\n**not bold** *not italic*\n```');
  });
});

describe('splitWhatsApp', () => {
  it('returns one piece for a short reply', () => {
    expect(splitWhatsApp('Short reply.')).toEqual(['Short reply.']);
  });

  it('cuts a long reply between paragraphs, and every piece fits', () => {
    const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}. ${'lorem ipsum '.repeat(40)}`);
    const pieces = splitWhatsApp(paragraphs.join('\n\n'));
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((piece) => piece.length <= WHATSAPP_PIECE)).toBe(true);
    expect(pieces.join('\n')).toContain('Paragraph 11.');
  });

  it('cuts a single line that is too long, so nothing is lost', () => {
    const line = 'x'.repeat(WHATSAPP_PIECE * 2 + 10);
    const pieces = splitWhatsApp(line);
    expect(pieces.every((piece) => piece.length <= WHATSAPP_PIECE)).toBe(true);
    expect(pieces.join('')).toBe(line);
  });

  it('closes a code block cut across pieces, and reopens it in the next', () => {
    const code = Array.from({ length: 400 }, (_, i) => `line ${i} of code here`).join('\n');
    const pieces = splitWhatsApp(`\`\`\`\n${code}\n\`\`\``);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect((piece.match(/```/g) ?? []).length % 2).toBe(0);
  });
});

/** The words only: WhatsApp needs no escape here, so a zero-width character is taken out before the words are compared. */
const words = (text: string) => text.replace(/\u200B/g, '');

describe('toWhatsApp, the audit rows', () => {
  it('keeps a code span that holds a backtick whole', () => {
    expect(toWhatsApp('Use ``a`b`` ok')).toBe('Use ```a`b``` ok');
  });

  it('leaves the marks inside code untouched', () => {
    expect(toWhatsApp('Code `a*b*c` and `**x**` and `~~kept~~` and `[x](y)`')).toBe('Code `a*b*c` and `**x**` and `~~kept~~` and `[x](y)`');
  });

  it('keeps the text of a code block that is not closed, or uses four backticks', () => {
    expect(toWhatsApp('```\n**x**')).toBe('```\n**x**\n```');
    expect(toWhatsApp('````\n**stays raw**\n````')).toBe('```\n**stays raw**\n```');
  });

  it('keeps double underscores around a Python name', () => {
    expect(words(toWhatsApp('call __init__ now'))).toBe('call __init__ now');
  });

  it('shows an escaped mark as the mark', () => {
    expect(words(toWhatsApp('\\*not italic\\*'))).toBe('*not italic*');
  });

  it('turns a link whose label has brackets into words and an address', () => {
    expect(words(toWhatsApp('[a link [with brackets] (x)](https://example.com/a)'))).toBe('a link [with brackets] (x) (https://example.com/a)');
  });

  it('keeps bold out of a heading, so no stray stars are left', () => {
    expect(toWhatsApp('# **Bold** title')).toBe('*Bold title*');
  });

  it('does not read a tilde used as "about" as a strike', () => {
    const out = toWhatsApp('about ~5 minutes and ~gone~');
    expect(words(out)).toBe('about ~5 minutes and ~gone~');
    expect(out).toContain('\u200B~5');
  });

  it('decodes an HTML entity in the words', () => {
    expect(words(toWhatsApp('&amp; &copy;'))).toBe('& ©');
  });
});

describe('splitWhatsApp, the audit rows', () => {
  it('never cuts an emoji in two', () => {
    const text = 'a'.repeat(WHATSAPP_PIECE - 1) + '😀'.repeat(3);
    const pieces = splitWhatsApp(text);
    expect(pieces.join('')).toBe(text);
    for (const piece of pieces) expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(piece)).toBe(false);
  });

  it('keeps each piece within the limit once the fence is added', () => {
    const code = `\`\`\`\n${'line of code here\n'.repeat(400)}\`\`\``;
    const pieces = splitWhatsApp(code);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(WHATSAPP_PIECE);
  });
});

describe('toWhatsApp, nesting and fences', () => {
  it('indents each level of a nested list by two spaces', () => {
    expect(toWhatsApp('- one\n  - two\n    - three')).toBe('- one\n  - two\n    - three');
  });

  it('does not close a code block early when its text holds a fence', () => {
    const out = toWhatsApp('````\nbefore\n```\ninside\n```\nafter\n````');
    // One block: it opens before the first line and closes after the last.
    expect(out.split('```').length - 1).toBe(2);
    expect(out.lastIndexOf('```')).toBeGreaterThan(out.indexOf('after'));
    expect(out).toContain('inside');
    expect(out).toContain('after');
  });
});

describe('a code block that holds three backticks on WhatsApp', () => {
  it('stays one code block to its end, and the words after it still read', () => {
    const out = toWhatsApp('````\nbefore\n```\ninside\n```\nafter\n````\n\nDone `ok` and *bold*');
    const inner = '`\u200B`\u200B`';
    expect(out.split('\n').slice(0, 7)).toEqual(['```', 'before', inner, 'inside', inner, 'after', '```']);
    expect(out.match(/```/g)).toHaveLength(2);
    expect(out).toContain('Done `ok`');
  });
});
