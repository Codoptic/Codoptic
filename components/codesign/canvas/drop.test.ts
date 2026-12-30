import { describe, expect, it } from 'vitest';
import { dropTarget, type Container } from './drop';

const kid = (id: string, x: number, y: number, w = 40, h = 40) => ({ id, x, y, w, h });
const row: Container = { id: 'row', x: 0, y: 0, w: 300, h: 60, horizontal: true, children: [kid('a', 10, 10), kid('b', 110, 10), kid('c', 210, 10)] };
const column: Container = { id: 'col', x: 400, y: 0, w: 60, h: 300, horizontal: false, children: [kid('d', 410, 10), kid('e', 410, 110)] };
const grid: Container = { id: 'grid', x: 0, y: 200, w: 300, h: 150, horizontal: true, children: [kid('g1', 10, 210), kid('g2', 110, 210), kid('g3', 10, 310), kid('g4', 110, 310)] };

describe('dropTarget', () => {
  it('places an element between two siblings in a row', () => {
    const drop = dropTarget({ x: 100, y: 30 }, [row]);
    expect(drop?.parentId).toBe('row');
    expect(drop?.index).toBe(1);
    expect(drop?.line).toEqual({ x: 110 - 1.5, y: 10, w: 3, h: 40 });
  });
  it('places an element after the last sibling when the pointer is past it', () => {
    expect(dropTarget({ x: 290, y: 30 }, [row])?.index).toBe(3);
  });
  it('uses a horizontal line in a column', () => {
    const drop = dropTarget({ x: 430, y: 180 }, [column]);
    expect(drop?.parentId).toBe('col');
    expect(drop?.index).toBe(2);
    expect(drop?.line?.h).toBe(3);
  });
  it('chooses the innermost container under the pointer', () => {
    const inner: Container = { id: 'inner', x: 20, y: 5, w: 80, h: 50, horizontal: true, children: [] };
    expect(dropTarget({ x: 30, y: 30 }, [row, inner])?.parentId).toBe('inner');
  });
  it('finds the slot in a wrapped grid by the nearest child, not by a single row', () => {
    const drop = dropTarget({ x: 15, y: 330 }, [grid]);
    expect(drop?.parentId).toBe('grid');
    expect(drop?.index).toBe(2);
  });
  it('is nothing when the pointer is outside every container', () => {
    expect(dropTarget({ x: 900, y: 900 }, [row, column])).toBeNull();
  });
  it('an empty container takes the element first, with no line to draw', () => {
    const empty: Container = { id: 'empty', x: 0, y: 0, w: 100, h: 100, horizontal: true, children: [] };
    expect(dropTarget({ x: 50, y: 50 }, [empty])).toEqual({ parentId: 'empty', index: 0, line: null });
  });
});
