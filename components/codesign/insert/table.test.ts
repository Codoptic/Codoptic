import { describe, expect, it } from 'vitest';
import type { DesignElement } from '@/lib/codesign/types';
import { addColumnOps, addRowOps, cellOps, removeColumnOps, removeRowOps, tableElement, tableGridOf } from './table';

const ids = () => {
  let n = 0;
  return () => `n${++n}`;
};
const grid3 = [['Name', 'Price', 'Stock'], ['', '', ''], ['', '', '']];

describe('tableElement', () => {
  it('starts as a three by three table with a heading row, and reads back as the same words', () => {
    const el = tableElement('t1', grid3, { x: 20, y: 30 });
    expect(el).toMatchObject({ id: 't1', tag: 'table', style: { position: 'absolute', left: '20px', top: '30px' } });
    expect(tableGridOf(el)).toEqual(grid3);
    const head = el.children[0] as DesignElement;
    expect(head.tag).toBe('thead');
    expect((head.children[0] as DesignElement).children[0]).toMatchObject({ tag: 'th' });
  });
});

describe('tableGridOf', () => {
  it('is null for anything that is not a table', () => {
    expect(tableGridOf({ id: 'x', tag: 'div', style: {}, children: [] })).toBeNull();
  });
});

describe('row and column changes', () => {
  it('adds a row with as many cells as the table has columns, at the end of the body', () => {
    const el = tableElement('t1', grid3, { x: 0, y: 0 });
    const ops = addRowOps('bd1', el, ids());
    expect(ops).toHaveLength(1);
    const op = ops[0]!;
    expect(op).toMatchObject({ op: 'insert', board: 'bd1' });
    if (op.op !== 'insert') throw new Error('expected insert');
    expect(op.element.tag).toBe('tr');
    expect(op.element.children).toHaveLength(3);
  });

  it('removes a row, but never the last one', () => {
    const el = tableElement('t1', grid3, { x: 0, y: 0 });
    const bodyRow = (((el.children[1] as DesignElement).children[0]) as DesignElement).id;
    expect(removeRowOps('bd1', el, bodyRow)).toEqual([{ op: 'remove', board: 'bd1', id: bodyRow }]);
    const one = tableElement('t2', [['Only']], { x: 0, y: 0 });
    expect(removeRowOps('bd1', one, ((one.children[0] as DesignElement).children[0] as DesignElement).id)).toEqual([]);
  });

  it('adds a column to every row, a heading cell in the heading and a plain cell in the body', () => {
    const el = tableElement('t1', grid3, { x: 0, y: 0 });
    const ops = addColumnOps('bd1', el, ids());
    expect(ops).toHaveLength(3);
    const tags = ops.map((o) => (o.op === 'insert' ? o.element.tag : ''));
    expect(tags).toEqual(['th', 'td', 'td']);
  });

  it('removes the last column, and never the last one left', () => {
    const el = tableElement('t1', grid3, { x: 0, y: 0 });
    expect(removeColumnOps('bd1', el)).toHaveLength(3);
    const one = tableElement('t2', [['Only'], [''], ['']], { x: 0, y: 0 });
    expect(removeColumnOps('bd1', one)).toEqual([]);
  });
});

describe('cellOps', () => {
  it('changes the words of one cell as a text change, and refuses words that are too long', () => {
    expect(cellOps('bd1', 'c1', 'Shoes')).toEqual([{ op: 'text', board: 'bd1', id: 'c1', text: 'Shoes' }]);
    expect(cellOps('bd1', 'c1', 'x'.repeat(201))).toBeNull();
  });
});
