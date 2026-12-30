// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { splitWhatsApp, toWhatsApp, WHATSAPP_PIECE } from '../channels/whatsappFormat';

describe('toWhatsApp', () => {
  it('turns Markdown marks into WhatsApp marks', () => {
    expect(toWhatsApp('**Bold** and *italic* and ~~gone~~ and `code`')).toBe('*Bold* and _italic_ and ~gone~ and ```code```');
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
