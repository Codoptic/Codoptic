import { describe, expect, it } from 'vitest';
import type { DesignElement } from '@/lib/codesign/types';
import { applyOps } from '@/lib/codesign/ops';
import { blankBoard, newDesign } from '@/lib/codesign/template';
import { newElement } from '../editor/insertElement';
import { chartSizeFor, iconSizeFor, textSizeFor } from '../editor/insertScale';
import type { InsertKind } from '../editor/shortcuts';
import { CHART_DRAWN_WIDTH, chartElement, chartScaleOf, sampleChart, type ChartKind } from './chart';
import { iconElement } from './icons';
import { tableElement } from './table';

/** A chart on a slide was refused by the design's own rules, and every test of its parts still passed (31 Dec 2026). */
describe('everything the Insert menu makes is taken by the design', () => {
  for (const [label, w, h, kind] of [['Slide 16:9', 1920, 1080, 'slide'], ['Phone', 390, 844, 'screen'], ['A4 page', 794, 1123, 'document']] as const) {
    const design = newDesign('d1', 'Test', 'empty', 0);
    const board = blankBoard({ label, w, h, kind }, design.pages[0]!.id);
    design.boards.push(board);
    const at = { x: 100, y: 100 };
    const made: Array<[string, DesignElement]> = [
      ...(['text', 'rectangle', 'circle', 'line', 'arrow'] as InsertKind[]).map((k): [string, DesignElement] => [k, newElement(k, `new-${k}`, at, board)]),
      ...(['bars', 'line', 'donut'] as ChartKind[]).map((k): [string, DesignElement] => [`${k} chart`, chartElement(`new-chart-${k}`, sampleChart(k), at, chartSizeFor(board).w / CHART_DRAWN_WIDTH)]),
      ['table', tableElement('new-table', [['A', 'B'], ['', '']], at, textSizeFor(board))],
      ['icon', iconElement('new-icon', 'heart', at, iconSizeFor(board))],
    ];
    for (const [name, element] of made) {
      it(`${name} on ${label}`, () => {
        const out = applyOps(design, [{ op: 'insert', board: board.id, at: { parent: board.root.id, index: 0 }, element }]);
        expect(out.ok ? '' : JSON.stringify(out)).toBe('');
      });
    }
  }
});

describe('a chart sized to its board', () => {
  const find = (e: DesignElement, tag: string): DesignElement | undefined => (e.tag === tag ? e : e.children.map((c) => ('tag' in c ? find(c, tag) : undefined)).find(Boolean));

  it('has its type, its box and its picture made bigger together', () => {
    const small = chartElement('c', sampleChart('bars'), { x: 0, y: 0 });
    const big = chartElement('c', sampleChart('bars'), { x: 0, y: 0 }, 2);
    expect(parseFloat(find(big, 'p')!.style['font-size']!)).toBe(2 * parseFloat(find(small, 'p')!.style['font-size']!));
    expect(find(big, 'svg')!.style.width).toBe('720px');
    // The bars are drawn in the view box, which scales them: scaling them too would double it.
    expect(find(big, 'rect')).toEqual(find(small, 'rect'));
  });

  it('keeps its size when its numbers are typed over', () => {
    const chart = chartElement('c', sampleChart('bars'), { x: 0, y: 0 }, 1.75);
    expect(chartScaleOf(chart)).toBeCloseTo(1.75, 2);
    expect(chartScaleOf({ style: {} })).toBe(1);
  });
});
