// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DIAGRAM_TIME_LIMIT_MS, mermaidPng, messagePieces, mermaidSpans, withDiagramWords } from '../diagramImage';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];
const FLOW = '```mermaid\nflowchart TD\n  A[Start] --> B[Done]\n```';

describe('Mermaid as a picture', () => {
  it('draws a flowchart as a PNG', async () => {
    const png = await mermaidPng('flowchart TD\n  A[Start] --> B[Done]');
    expect(png).not.toBeNull();
    expect([...png!.subarray(0, 4)]).toEqual(PNG_SIGNATURE);
  }, 30_000);

  it('gives null for a diagram kind it does not draw, and for source it cannot read', async () => {
    expect(await mermaidPng('pie title Pets\n  "Dogs" : 3')).toBeNull();
    expect(await mermaidPng('flowchart TD\n  A --> ')).toBeNull();
  }, 30_000);

  it('gives null for a diagram with a statement it cannot read, so no words are left out of the picture', async () => {
    expect(await mermaidPng('graph TD\n  A[Start] --> B\n  B --> C ]')).toBeNull();
  }, 30_000);

  it('gives null when the layout takes longer than the limit', async () => {
    expect(await mermaidPng('flowchart TD\n  A --> B', 1)).toBeNull();
    expect(DIAGRAM_TIME_LIMIT_MS).toBeGreaterThan(1000);
  });

  it('finds the fences of a message with their places in it', () => {
    const spans = mermaidSpans(`before\n\n${FLOW}\n\nafter`);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.source).toContain('flowchart TD');
  });

  it('replaces each fence with words for places with no picture', () => {
    expect(withDiagramWords(`one\n\n${FLOW}\n\ntwo`, 'Diagram: open it in Codoptic')).toBe('one\n\nDiagram: open it in Codoptic\n\ntwo');
  });

  it('cuts a message at each diagram that can be drawn, in order', async () => {
    const pieces = await messagePieces(`first words\n\n${FLOW}\n\nlast words`);
    expect(pieces.map((p) => p.kind)).toEqual(['text', 'diagram', 'text']);
    expect(pieces[0]!.source).toContain('first words');
    expect(pieces[2]!.source).toContain('last words');
  }, 30_000);

  it('keeps a diagram that cannot be drawn in the words, as its source', async () => {
    const pieces = await messagePieces('```mermaid\npie title Pets\n  "Dogs" : 3\n```');
    expect(pieces.map((p) => p.kind)).toEqual(['text']);
  }, 30_000);
});

describe('Mermaid in mail', () => {
  it('puts a drawn diagram in the page by cid, with its source under it, and attaches the picture', async () => {
    const { markdownMailWithPictures } = await import('../email');
    const mail = await markdownMailWithPictures(`Plan:\n\n${FLOW}\n\nDone.`);
    expect(mail.attachments).toHaveLength(1);
    expect(mail.attachments[0]!.cid).toBe('diagram-1@codoptic');
    expect([...mail.attachments[0]!.content.subarray(0, 4)]).toEqual(PNG_SIGNATURE);
    expect(mail.html).toContain('src="cid:diagram-1@codoptic"');
    expect(mail.html).toContain('A[Start] --&#62; B[Done]');
    expect(mail.html).not.toContain('src="http');
  }, 30_000);

  it('keeps a diagram that cannot be drawn as its source, with no attachment', async () => {
    const { markdownMailWithPictures } = await import('../email');
    const mail = await markdownMailWithPictures('```mermaid\npie title Pets\n  "Dogs" : 3\n```');
    expect(mail.attachments).toEqual([]);
    expect(mail.html).toContain('pie title Pets');
    expect(mail.html).not.toContain('cid:');
  }, 30_000);
});
