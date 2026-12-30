import { describe, expect, it } from 'vitest';
import type { DesignElement } from '@/lib/codesign/types';
import { handleCursor, keepsRatioByDefault, resizeRect, scaleInGroup } from './resize';

const box = { x: 10, y: 10, w: 100, h: 50 };
const none = { keepRatio: false, fromCentre: false };

describe('resizeRect', () => {
  it('an edge handle moves only its own edge', () => {
    expect(resizeRect(box, 'e', { dx: 20, dy: 0 }, none)).toEqual({ x: 10, y: 10, w: 120, h: 50 });
    expect(resizeRect(box, 'w', { dx: 20, dy: 0 }, none)).toEqual({ x: 30, y: 10, w: 80, h: 50 });
    expect(resizeRect(box, 'n', { dx: 0, dy: -10 }, none)).toEqual({ x: 10, y: 0, w: 100, h: 60 });
  });
  it('a corner handle moves its two edges, the opposite corner stays put', () => {
    expect(resizeRect(box, 'se', { dx: 20, dy: 10 }, none)).toEqual({ x: 10, y: 10, w: 120, h: 60 });
    expect(resizeRect(box, 'nw', { dx: 20, dy: 10 }, none)).toEqual({ x: 30, y: 20, w: 80, h: 40 });
  });
  it('keeps the proportion at a corner, using the bigger change', () => {
    expect(resizeRect(box, 'se', { dx: 20, dy: 0 }, { keepRatio: true, fromCentre: false })).toEqual({ x: 10, y: 10, w: 120, h: 60 });
  });
  it('keeps the proportion from an edge and centres the other side', () => {
    expect(resizeRect(box, 'e', { dx: 20, dy: 0 }, { keepRatio: true, fromCentre: false })).toEqual({ x: 10, y: 5, w: 120, h: 60 });
  });
  it('from the centre grows both sides at once', () => {
    expect(resizeRect(box, 'e', { dx: 20, dy: 0 }, { keepRatio: false, fromCentre: true })).toEqual({ x: -10, y: 10, w: 140, h: 50 });
  });
  it('never goes below four pixels', () => {
    expect(resizeRect(box, 'e', { dx: -200, dy: 0 }, none)).toEqual({ x: 10, y: 10, w: 4, h: 50 });
    expect(resizeRect(box, 'nw', { dx: 500, dy: 500 }, none)).toEqual({ x: 106, y: 56, w: 4, h: 4 });
  });
});

describe('scaleInGroup', () => {
  it('scales each member of a selection with its group', () => {
    expect(scaleInGroup({ x: 0, y: 0, w: 100, h: 100 }, { x: 0, y: 0, w: 200, h: 100 }, { x: 10, y: 10, w: 20, h: 20 })).toEqual({ x: 20, y: 10, w: 40, h: 20 });
  });
});

describe('handleCursor', () => {
  it('shows the cursor that matches the direction of the handle', () => {
    expect(handleCursor('nw')).toBe('nwse-resize');
    expect(handleCursor('se')).toBe('nwse-resize');
    expect(handleCursor('ne')).toBe('nesw-resize');
    expect(handleCursor('w')).toBe('ew-resize');
    expect(handleCursor('s')).toBe('ns-resize');
  });
});

describe('keepsRatioByDefault', () => {
  const el = (tag: DesignElement['tag'], style: Record<string, string> = {}): DesignElement => ({ id: 'x', tag, style, children: [] });
  it('pictures and circles keep their proportion; other boxes do not', () => {
    expect(keepsRatioByDefault(el('img'))).toBe(true);
    expect(keepsRatioByDefault(el('svg'))).toBe(true);
    expect(keepsRatioByDefault(el('div', { 'border-radius': '50%' }))).toBe(true);
    expect(keepsRatioByDefault(el('div'))).toBe(false);
  });
});
