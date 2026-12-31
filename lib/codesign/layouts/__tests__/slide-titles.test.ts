/**
 * One title style on every content slide: the title of each content layout is set at the same size and weight as the
 * title of the agenda slide, which uses the shared title role.
 */
import { describe, expect, it } from 'vitest';
import type { DesignElement, DesignNode } from '../../types';
import { fillLayout } from '../fill';
import { THEMES } from '../themes';

const isEl = (n: DesignNode): n is DesignElement => 'tag' in n;
const every = (e: DesignElement, out: DesignElement[] = []): DesignElement[] => {
  out.push(e);
  for (const c of e.children) if (isEl(c)) every(c, out);
  return out;
};

const CONTENT: Array<{ layout: string; content: Record<string, unknown> }> = [
  { layout: 'slide-table', content: { kicker: 'Money', title: 'Costs', table: { columns: ['Item', 'Cost'], rows: [['Beds', '$7,200'], ['Tank', '$2,400']] }, source: '' } },
  { layout: 'slide-chart-hero', content: { kicker: '', title: 'Budget', chart: { kind: 'bars', labels: ['Beds', 'Tank', 'Path'], values: [7200, 2400, 900], title: 'Spend by item' }, takeaway: 'Beds cost most.' } },
  { layout: 'slide-steps-icons', content: { title: 'Eight weeks of work', steps: ['Plan', 'Build', 'Check'] } },
];

function titleSize(layout: string, content: Record<string, unknown>, theme: string): { size: string | undefined; weight: string | undefined; text: string } {
  const r = fillLayout(layout, { theme, size: 'slide', content: content as never });
  if (!r.ok) throw new Error(`${layout}: ${r.errors.join(' | ')}`);
  const title = every(r.root).find((e) => e.children.some((c) => !isEl(c) && c.text.includes(String(content.title))));
  if (!title) throw new Error(`${layout}: no title element`);
  return { size: title.style['font-size'], weight: title.style['font-weight'], text: String(content.title) };
}

describe('content slide titles share one style', () => {
  for (const theme of THEMES.map((t) => t.id)) {
    it(`${theme}: table, chart and steps titles match the agenda title`, () => {
      const reference = titleSize('slide-agenda-rows', { title: 'Next steps', items: ['One', 'Two', 'Three'] }, theme);
      for (const c of CONTENT) {
        const got = titleSize(c.layout, c.content, theme);
        expect(got.size, `${c.layout} title size`).toBe(reference.size);
        expect(got.weight, `${c.layout} title weight`).toBe(reference.weight);
      }
    });
  }
});
