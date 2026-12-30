/** Every layout in one list, in family order. Pure. */
import { SLIDE_LAYOUTS } from './families/slides';
import type { Family, Layout } from './types';

export const LAYOUTS: Layout[] = [
  ...SLIDE_LAYOUTS,
];

const BY_ID = new Map(LAYOUTS.map((l) => [l.id, l]));

export function findLayout(id: string): Layout | undefined {
  return BY_ID.get(id);
}

export function layoutIds(): string[] {
  return LAYOUTS.map((l) => l.id);
}

export function layoutsOf(family: Family): Layout[] {
  return LAYOUTS.filter((l) => l.family === family);
}
