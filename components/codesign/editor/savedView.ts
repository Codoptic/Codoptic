/** The last view a person had of each design, kept on this Mac so the canvas opens where they left it. */
import type { View } from '../canvas/viewport';

export interface ViewStore { getItem(key: string): string | null; setItem(key: string, value: string): void }

const key = (design: string) => `codesign-view:${design}`;

function browserStore(): ViewStore | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

const isView = (v: unknown): v is View => {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.x === 'number' && typeof o.y === 'number' && typeof o.zoom === 'number' && Number.isFinite(o.x) && Number.isFinite(o.y) && o.zoom > 0 && Number.isFinite(o.zoom);
};

export function loadView(design: string, store: ViewStore | null = browserStore()): View | null {
  if (!store) return null;
  try {
    const raw = store.getItem(key(design));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isView(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveView(design: string, view: View, store: ViewStore | null = browserStore()): void {
  if (!store) return;
  try {
    store.setItem(key(design), JSON.stringify({ x: view.x, y: view.y, zoom: view.zoom }));
  } catch {
    // A full or blocked store only loses the saved place; the canvas still works.
  }
}
