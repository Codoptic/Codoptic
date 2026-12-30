import { describe, expect, it, vi } from 'vitest';
import { insertMenuItems, type InsertHandlers } from './insertItems';

function handlers(): InsertHandlers {
  const fn = () => vi.fn();
  return {
    text: fn(), rectangle: fn(), circle: fn(), line: fn(), arrow: fn(), picture: fn(), icon: fn(),
    chart: fn(), table: fn(),
  } as unknown as InsertHandlers;
}

describe('insertMenuItems', () => {
  it('groups the inserts as Text, Shape, Picture, Icon, Chart and Table, in that order', () => {
    const labels = insertMenuItems(handlers()).map((item) => item.label);
    expect(labels).toEqual(['Text', 'Shape', 'Picture', 'Icon', 'Chart', 'Table']);
  });

  it('gives each insert a key, so a letter chooses it while the menu is open', () => {
    const items = insertMenuItems(handlers());
    const keys = items.map((item) => item.shortcut);
    expect(keys).toEqual(['T', undefined, 'P', 'I', undefined, 'G']);
    expect(new Set(keys.filter(Boolean)).size).toBe(keys.filter(Boolean).length);
  });

  it('lists the four shapes under Shape and the three chart kinds under Chart', () => {
    const items = insertMenuItems(handlers());
    const shape = items.find((item) => item.label === 'Shape')!;
    expect(shape.items?.map((item) => item.label)).toEqual(['Rectangle', 'Circle', 'Line', 'Arrow']);
    const chart = items.find((item) => item.label === 'Chart')!;
    expect(chart.items?.map((item) => item.label)).toEqual(['Bars', 'Line', 'Donut']);
  });

  it('runs the handler of the item chosen, with the chart kind for a chart', () => {
    const h = handlers();
    const items = insertMenuItems(h);
    items.find((item) => item.label === 'Shape')!.items!.find((item) => item.label === 'Arrow')!.onSelect!();
    expect(h.arrow).toHaveBeenCalledTimes(1);
    items.find((item) => item.label === 'Chart')!.items!.find((item) => item.label === 'Donut')!.onSelect!();
    expect(h.chart).toHaveBeenCalledWith('donut');
  });
});
