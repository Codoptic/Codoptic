import { afterAll, describe, expect, it } from 'vitest';
import { findLayout } from '../../layouts';
import { sampleContent } from '../../layouts/__tests__/samples';
import type { DesignElement, DesignNode } from '../../types';
import { fillBoardContent } from '../fill';
import { closeMeasure, measureFilled } from '../measure-filled';
import { createDesignForTest } from './design-fixture';

afterAll(async () => closeMeasure());

function findNamed(el: DesignElement, name: string): DesignElement | undefined {
  if (el.name === name) return el;
  for (const c of el.children) {
    if ('tag' in c) {
      const hit = findNamed(c, name);
      if (hit) return hit;
    }
  }
  return undefined;
}

const narrow = (el: DesignElement, name: string): boolean => {
  if (el.name === name) { el.style.width = '40px'; return true; }
  return el.children.some((c: DesignNode) => 'tag' in c && narrow(c, name));
};

describe('a filled board is measured in the browser before it is added', () => {
  it('reports nothing for sample words that fit their boxes', async () => {
    const layout = findLayout('slide-statement')!;
    const r = await fillBoardContent({ layout: layout.id, theme: 'paper-serif', content: sampleContent(layout, 'typical', false, false) });
    if (!r.ok) throw new Error(r.errors.join('; '));
    expect(await measureFilled(createDesignForTest(), r)).toEqual([]);
  }, 60_000);

  it('reports the element whose words do not fit, with the height they need and the height of the box', async () => {
    const layout = findLayout('slide-statement')!;
    const r = await fillBoardContent({ layout: layout.id, theme: 'paper-serif', content: sampleContent(layout, 'typical', false, false) });
    if (!r.ok) throw new Error(r.errors.join('; '));
    const target = findNamed(r.root, 'statement');
    expect(target).toBeDefined();
    narrow(r.root, 'statement');
    const found = await measureFilled(createDesignForTest(), r);
    const hit = found.find((f) => f.id === target?.id);
    expect(hit).toBeDefined();
    expect(hit!.need).toBeGreaterThan(hit!.room);
  }, 60_000);
});
