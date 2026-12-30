import { describe, expect, it } from 'vitest';
import { pictureWithin } from '../diagramImage';
import { messagePieces } from '../diagramImage';

describe('diagram pictures', () => {
  it('lowers the scale of a picture that is too large, and gives up when even the smallest is too large', () => {
    const widths: number[] = [];
    const render = (width: number) => { widths.push(width); return Buffer.alloc(width * 100); };
    const small = pictureWithin(render, 4000, 300_000);
    expect(small).not.toBeNull();
    expect(small!.length).toBeLessThanOrEqual(300_000);
    expect(widths[0]).toBe(4000);
    expect(widths.length).toBeGreaterThan(1);
    expect(pictureWithin(() => Buffer.alloc(900_000), 4000, 300_000)).toBeNull();
  });

  it('says in one plain line that a diagram which cannot be drawn can be seen in Codoptic, and keeps its source', async () => {
    const pieces = await messagePieces('Look:\n\n```mermaid\nclassDiagram\nA <|-- B\n```');
    const words = pieces.map((piece) => piece.source).join('\n');
    expect(words).toContain('can be seen in Codoptic');
    expect(words).toContain('classDiagram');
  });
});

describe('email and an undrawn diagram', () => {
  it('says in one plain line, in the text and the page, that the diagram can be seen in Codoptic', async () => {
    const { markdownMail } = await import('../email');
    const mail = markdownMail('Look:\n\n```mermaid\nclassDiagram\nA <|-- B\n```');
    expect(mail.text).toContain('can be seen in Codoptic');
    expect(mail.html).toContain('can be seen in Codoptic');
    expect(mail.text).toContain('classDiagram');
  });
});
