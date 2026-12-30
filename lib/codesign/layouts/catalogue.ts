/** Every layout in one list, in family order. Pure. */
import { DASHBOARD_LAYOUTS } from './families/dashboard';
import { PHONE_LAYOUTS } from './families/phone';
import { POSTER_LAYOUTS } from './families/poster';
import { PRINT_LAYOUTS } from './families/print';
import { SLIDE_LAYOUTS } from './families/slides';
import { SLIDE_DESIGNED_LAYOUTS } from './families/slides-designed';
import { SOCIAL_LAYOUTS } from './families/social';
import { WEB_LAYOUTS } from './families/web';
import { WEB_PAGE_LAYOUTS } from './families/web-page';
import type { Family, Layout } from './types';

export const LAYOUTS: Layout[] = [
  ...SLIDE_LAYOUTS,
  ...SLIDE_DESIGNED_LAYOUTS,
  ...PRINT_LAYOUTS.filter((l) => l.family === 'report'),
  ...POSTER_LAYOUTS,
  ...SOCIAL_LAYOUTS,
  ...PHONE_LAYOUTS,
  ...WEB_LAYOUTS,
  ...WEB_PAGE_LAYOUTS,
  ...DASHBOARD_LAYOUTS,
  ...PRINT_LAYOUTS.filter((l) => l.family === 'price'),
  ...PRINT_LAYOUTS.filter((l) => l.family === 'certificate'),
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
