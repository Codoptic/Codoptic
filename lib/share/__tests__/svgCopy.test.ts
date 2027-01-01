// @vitest-environment node
/**
 * V11 point 2: a shared copy keeps the drawing attributes of the design (fill, stroke, place, size), and every allowed attribute
 * is either kept or left out with a written reason.
 */
import { describe, expect, it } from 'vitest';
import { ATTR_SET } from '@/lib/codesign/allow';
import type { Design, DesignElement } from '@/lib/codesign/types';
import { buildSnapshot, KEPT_ATTRS, LEFT_OUT_ATTRS } from '../snapshot';

const el = (id: string, tag: DesignElement['tag'], attrs: Record<string, string> = {}, style: Record<string, string> = {}, children: DesignElement['children'] = []): DesignElement => ({ id, tag, style, attrs, children });

function designWith(root: DesignElement): Design {
  return {
    format: 1, id: 'f'.repeat(16), title: 'Icons', revision: 3, createdAt: 1, updatedAt: 1, pages: [], notes: [], tokens: [], tweaks: [], components: [], comments: [], states: {}, assets: {},
    boards: [{ id: 'bA', name: 'Icon', page: 'p', kind: 'screen', x: 0, y: 0, w: 100, h: 100, root: el('root', 'div', {}, { width: '100px', height: '100px' }, [root]) }],
  } as unknown as Design;
}

describe('attributes a shared copy keeps', () => {
  it('keeps or leaves out every allowed attribute, and gives a reason for each one left out', () => {
    for (const name of ATTR_SET) expect(KEPT_ATTRS.has(name) !== LEFT_OUT_ATTRS.has(name), `${name} is both or neither`).toBe(true);
    for (const [name, reason] of LEFT_OUT_ATTRS) expect(reason.length, `${name} needs a reason`).toBeGreaterThan(20);
    for (const name of KEPT_ATTRS) expect(ATTR_SET.has(name)).toBe(true);
  });

  it('keeps the fill, stroke, place and size of a drawing in the copy', () => {
    const icon = el('svg1', 'svg', { viewBox: '0 0 24 24', width: '48', height: '48' }, {}, [
      el('p1', 'path', { d: 'M12 2 L22 20 H2 Z', fill: '#e0245e', stroke: '#1d3557', 'stroke-width': '2', 'stroke-linejoin': 'round' }),
      el('c1', 'circle', { cx: '12', cy: '14', r: '3', fill: '#ffffff', opacity: '0.5', transform: 'translate(1 1)' }),
      el('r1', 'rect', { x: '1', y: '2', width: '4', height: '5', rx: '1' }),
    ]);
    const snapshot = buildSnapshot(designWith(icon), ['bA'], () => null, 1);
    const html = snapshot.boards[0]!.html;
    for (const text of ['fill="#e0245e"', 'stroke="#1d3557"', 'stroke-width="2"', 'stroke-linejoin="round"', 'cx="12"', 'r="3"', 'opacity="0.5"', 'transform="translate(1 1)"', 'rx="1"', 'viewBox="0 0 24 24"', 'width="48"']) {
      expect(html, text).toContain(text);
    }
  });

  it('leaves out the name and the sample mark, and keeps the words they belong to', () => {
    const form = el('i1', 'input', { type: 'text', name: 'owner-only-field', value: 'Spring' }, {});
    const price = el('s1', 'span', { 'data-sample': 'yes', 'data-chart': '[1,2,3]' }, {}, [{ text: 'Sample price' }]);
    const snapshot = buildSnapshot(designWith(el('d1', 'div', {}, {}, [form, price])), ['bA'], () => null, 1);
    const html = snapshot.boards[0]!.html;
    expect(html).not.toContain('owner-only-field');
    expect(html).not.toContain('data-sample');
    expect(html).not.toContain('data-chart');
    expect(html).toContain('Sample price');
  });
});
