/** A design's own font name is written to the Word file, and the note says when a reader may not have it (V10 point 5). */
import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { exportWord, wordNotes, wordPlan } from '../docx';
import { readZip } from '../zip';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}): DesignElement => ({ id, tag, style, children });

function design(fontFamily: string): Design {
  const d = newDesign('0123456789abcdef', 'Type', 'screen', 0);
  const board = d.boards[0]!;
  board.name = 'Type';
  board.w = 900;
  board.root.style['font-family'] = fontFamily;
  board.root.children = [el('p', 'p', [{ text: 'Hello' }])];
  return d;
}

describe("the design's font name is kept", () => {
  it('names a non-Office font in the Word file and notes that a substitute may show', async () => {
    const d = design('"Inter", sans-serif');
    const { bytes, notes } = await exportWord(d, [d.boards[0]!.id], {});
    const styles = readZip(bytes).find((f) => f.name === 'word/styles.xml')?.bytes.toString('utf8') ?? '';
    expect(styles).toContain('w:ascii="Inter"');
    expect(notes.join(' ')).toContain('Inter');
    expect(notes.join(' ')).toContain('substitute');
    expect(notes.join(' ')).not.toContain('..');
  });

  it('an Office font needs no note', () => {
    const d = design('Arial, sans-serif');
    const plan = wordPlan(d, [d.boards[0]!.id], {});
    expect(plan.look.substituted).toEqual([]);
    expect(wordNotes(plan.left, plan.look).join(' ')).not.toContain('substitute');
  });
});
