/**
 * Board sizes, one type scale per board family, and the spacing scale. Pure data.
 * Every margin is at least 5% of the board's short side. Body text on a 1280-wide slide is 20 px or more.
 */
import type { Role, RoleStyle, ScaleKey, ScaleTable, SizeKey, SizeSpec } from './types';

export const SIZES: Record<SizeKey, SizeSpec> = {
  slide: { key: 'slide', name: 'Slide', w: 1280, h: 720, kind: 'slide', scale: 'slide', margin: 72, gutter: 32 },
  page: { key: 'page', name: 'Page', w: 794, h: 1123, kind: 'document', scale: 'page', margin: 56, gutter: 28 },
  'page-landscape': { key: 'page-landscape', name: 'Page landscape', w: 1123, h: 794, kind: 'document', scale: 'page', margin: 56, gutter: 28 },
  poster: { key: 'poster', name: 'Poster', w: 1080, h: 1528, kind: 'poster', scale: 'poster', margin: 90, gutter: 40 },
  'poster-wide': { key: 'poster-wide', name: 'Poster wide', w: 1528, h: 1080, kind: 'poster', scale: 'poster-wide', margin: 90, gutter: 40 },
  square: { key: 'square', name: 'Square', w: 1080, h: 1080, kind: 'social', scale: 'social-square', margin: 72, gutter: 32 },
  upright: { key: 'upright', name: 'Upright', w: 1080, h: 1350, kind: 'social', scale: 'social-square', margin: 72, gutter: 32 },
  story: { key: 'story', name: 'Story', w: 1080, h: 1920, kind: 'social', scale: 'social-story', margin: 88, gutter: 32 },
  wide: { key: 'wide', name: 'Wide', w: 1200, h: 630, kind: 'social', scale: 'social-wide', margin: 56, gutter: 28 },
  phone: { key: 'phone', name: 'Phone', w: 390, h: 844, kind: 'screen', scale: 'phone', margin: 24, gutter: 14 },
  web: { key: 'web', name: 'Web section', w: 1440, h: 900, fluid: true, kind: 'screen', scale: 'web', margin: 96, gutter: 32 },
  screen: { key: 'screen', name: 'Screen', w: 1440, h: 900, kind: 'screen', scale: 'web', margin: 96, gutter: 32 },
  'web-phone': { key: 'web-phone', name: 'Web section, phone', w: 390, h: 844, fluid: true, kind: 'screen', scale: 'web-phone', margin: 20, gutter: 14 },
};

/** Phone app screens. The web section on a phone (web-phone) has its own table: its headline steps down to 48 px so a long line wraps into balanced lines with no single word left on the last line. */
const PHONE_SCALE: ScaleTable = {
  hero: { size: 52, line: 1.0, face: 'display' },
  title: { size: 34, line: 1.1, face: 'display' },
  heading: { size: 22, line: 1.2, face: 'body' },
  lead: { size: 18, line: 1.35, face: 'body' },
  body: { size: 16, line: 1.45, face: 'body' },
  small: { size: 13, line: 1.35, face: 'body' },
  label: { size: 12, line: 1.2, face: 'body', caps: true, tracking: 0.1 },
  figure: { size: 60, line: 1.12, face: 'display' },
  quote: { size: 26, line: 1.2, face: 'display' },
};

/** The upright poster's type scale. */
const POSTER_UPRIGHT: ScaleTable = {
    hero: { size: 260, line: 1, face: 'display' },
    title: { size: 128, line: 1.1, face: 'display' },
    heading: { size: 66, line: 1.12, face: 'display' },
    lead: { size: 46, line: 1.2, face: 'body' },
    body: { size: 36, line: 1.3, face: 'body' },
    small: { size: 30, line: 1.3, face: 'body' },
    label: { size: 30, line: 1.25, face: 'body', caps: true, tracking: 0.12 },
    figure: { size: 330, line: 1, face: 'display' },
    quote: { size: 84, line: 1.05, face: 'display' },
};

/** The wide poster is 0.7 as tall, so its type is the upright scale at 0.72 in size, line heights kept. */
const POSTER_WIDE: ScaleTable = Object.fromEntries(
  Object.entries(POSTER_UPRIGHT).map(([role, st]) => [role, { ...st, size: Math.round(st.size * 0.72 * 10) / 10 }]),
) as ScaleTable;

export const SCALES: Record<ScaleKey, ScaleTable> = {
  slide: {
    hero: { size: 150, line: 1, face: 'display' },
    title: { size: 88, line: 1.05, face: 'display' },
    heading: { size: 52, line: 1.15, face: 'body' },
    lead: { size: 36, line: 1.3, face: 'body' },
    body: { size: 28, line: 1.4, face: 'body' },
    small: { size: 24, line: 1.35, face: 'body' },
    label: { size: 22, line: 1.2, face: 'body', caps: true, tracking: 0.14 },
    figure: { size: 300, line: 1, face: 'display' },
    quote: { size: 72, line: 1.15, face: 'display' },
  },
  // Print: every line box is a multiple of the 7 px baseline grid (hero 70, title 35, heading 28, lead 28, body 21,
  // small 21, label 21, figure 70, quote 35). Body is 14 px, which is 10.5 pt.
  page: {
    hero: { size: 56, line: 1.25, face: 'display' },
    title: { size: 28, line: 1.25, face: 'display' },
    heading: { size: 18, line: 28 / 18, face: 'body' },
    lead: { size: 16, line: 1.75, face: 'body' },
    body: { size: 14, line: 1.5, face: 'body' },
    small: { size: 13, line: 21 / 13, face: 'body' },
    label: { size: 12, line: 1.75, face: 'body', caps: true, tracking: 0.12 },
    figure: { size: 56, line: 1.25, face: 'display' },
    quote: { size: 24, line: 35 / 24, face: 'display' },
  },
  poster: POSTER_UPRIGHT,
  'poster-wide': POSTER_WIDE,
  'social-square': {
    hero: { size: 150, line: 1, face: 'display' },
    title: { size: 96, line: 1.1, face: 'display' },
    heading: { size: 56, line: 1.12, face: 'display' },
    lead: { size: 42, line: 1.25, face: 'body' },
    body: { size: 34, line: 1.3, face: 'body' },
    small: { size: 28, line: 1.3, face: 'body' },
    label: { size: 28, line: 1.25, face: 'body', caps: true, tracking: 0.12 },
    figure: { size: 230, line: 1, face: 'display' },
    quote: { size: 72, line: 1.08, face: 'display' },
  },
  'social-story': {
    hero: { size: 170, line: 1, face: 'display' },
    title: { size: 110, line: 1.1, face: 'display' },
    heading: { size: 62, line: 1.12, face: 'display' },
    lead: { size: 46, line: 1.25, face: 'body' },
    body: { size: 38, line: 1.3, face: 'body' },
    small: { size: 30, line: 1.3, face: 'body' },
    label: { size: 30, line: 1.25, face: 'body', caps: true, tracking: 0.12 },
    figure: { size: 260, line: 1, face: 'display' },
    quote: { size: 80, line: 1.08, face: 'display' },
  },
  'social-wide': {
    hero: { size: 96, line: 1, face: 'display' },
    title: { size: 66, line: 1.1, face: 'display' },
    heading: { size: 40, line: 1.12, face: 'display' },
    lead: { size: 32, line: 1.25, face: 'body' },
    body: { size: 28, line: 1.3, face: 'body' },
    small: { size: 28, line: 1.3, face: 'body' },
    label: { size: 22, line: 1.25, face: 'body', caps: true, tracking: 0.12 },
    figure: { size: 150, line: 1, face: 'display' },
    quote: { size: 48, line: 1.08, face: 'display' },
  },
  phone: PHONE_SCALE,
  'web-phone': { ...PHONE_SCALE, hero: { size: 48, line: 1, face: 'display' } },
  web: {
    hero: { size: 104, line: 1, face: 'display' },
    title: { size: 60, line: 1.1, face: 'display' },
    heading: { size: 34, line: 1.15, face: 'display' },
    lead: { size: 22, line: 1.45, face: 'body' },
    body: { size: 18, line: 1.55, face: 'body' },
    small: { size: 15, line: 1.45, face: 'body' },
    label: { size: 14, line: 1.2, face: 'body', caps: true, tracking: 0.12 },
    figure: { size: 96, line: 1, face: 'display' },
    quote: { size: 40, line: 1.2, face: 'display' },
  },
};

/** The spacing scale in px. Layouts use these values only. */
export const SPACE = [4, 8, 12, 16, 24, 32, 48, 64, 96] as const;

/** Each type step down the scale multiplies the size by this. Two steps shrink to about 74% and hold about 1.35 times the text. */
export const STEP_FACTOR = 0.86;
/** Most type steps down a text slot may take before its text is refused. */
export const MAX_STEPS = 2;

/** How many characters a slot holds at a step: the limit grows by the area the smaller type frees. */
export function capacityAt(max: number, step: number): number {
  return Math.floor(max / STEP_FACTOR ** (2 * step));
}

/** A role's style at a step: the size scaled down, the line height kept. */
export function roleAt(scale: ScaleTable, role: Role, step = 0): RoleStyle {
  const base = scale[role];
  return { ...base, size: Math.round(base.size * STEP_FACTOR ** step * 10) / 10 };
}

export function sizeOf(key: SizeKey): SizeSpec {
  return SIZES[key];
}
