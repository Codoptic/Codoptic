/** A board wider than high is a landscape page in Word; a mixed file has one section per board (V10 point 6). */
import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { exportWord, wordPlan } from '../docx';
import { readZip } from '../zip';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], style: Record<string, string> = {}): DesignElement => ({ id, tag, style, children });

function design(boards: { w: number; h: number; text: string }[]): Design {
  const d = newDesign('0123456789abcdef', 'Pack', 'screen', 0);
  const first = d.boards[0]!;
  d.boards = boards.map((b, i) => {
    const copy = JSON.parse(JSON.stringify(first)) as typeof first;
    copy.id = `${first.id}-${i}`;
    copy.name = `Board ${i + 1}`;
    copy.w = b.w;
    copy.h = b.h;
    copy.root.children = [el(`t${i}`, 'p', [{ text: b.text }], { 'font-size': '16px' })];
    return copy;
  });
  return d;
}

const sectionsOf = async (d: Design) => {
  const { bytes } = await exportWord(d, d.boards.map((b) => b.id), {});
  const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
  return [...xml.matchAll(/<w:pgSz[^>]*\/>/g)].map((m) => m[0]);
};

describe('landscape and portrait boards in Word', () => {
  it('a slide (wider than high) is one landscape section, scaled to the landscape text width', async () => {
    const d = design([{ w: 1280, h: 720, text: 'A slide with words on it.' }]);
    const plan = wordPlan(d, d.boards.map((b) => b.id), {});
    expect(plan.doc.pages![0]!.landscape).toBe(true);
    const sizes = await sectionsOf(d);
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).toMatch(/w:w="16838"/);
    expect(sizes[0]).toMatch(/w:h="11906"/);
    expect(sizes[0]).toMatch(/w:orient="landscape"/);
  });

  it('a mixed file has one section per board, each on its own page shape', async () => {
    const d = design([{ w: 400, h: 800, text: 'A phone screen.' }, { w: 1280, h: 720, text: 'A slide.' }, { w: 400, h: 800, text: 'Another screen.' }]);
    const sizes = await sectionsOf(d);
    expect(sizes).toHaveLength(3);
    expect(sizes[0]).not.toMatch(/orient="landscape"/);
    expect(sizes[1]).toMatch(/w:orient="landscape"/);
    expect(sizes[2]).not.toMatch(/orient="landscape"/);
  });
});
