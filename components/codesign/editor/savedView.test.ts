import { describe, expect, it } from 'vitest';
import { loadView, saveView, type ViewStore } from './savedView';

function memory(): ViewStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe('saved view', () => {
  it('keeps the last view of each design and gives it back', () => {
    const store = memory();
    saveView('d1', { x: 10, y: 20, zoom: 0.5 }, store);
    expect(loadView('d1', store)).toEqual({ x: 10, y: 20, zoom: 0.5 });
    expect(loadView('d2', store)).toBeNull();
  });

  it('ignores a stored value that is not a view, rather than opening on nonsense', () => {
    const store = memory();
    store.data.set('codesign-view:d1', '{"x":"no","y":1,"zoom":0}');
    store.data.set('codesign-view:d2', 'not json');
    expect(loadView('d1', store)).toBeNull();
    expect(loadView('d2', store)).toBeNull();
  });
});
