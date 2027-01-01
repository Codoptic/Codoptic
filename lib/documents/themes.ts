/**
 * Theme tokens. Each theme differs in character, not only in colour: type pairing, scale, margins, surface style,
 * the cover treatment and how numbers are set. Every face is one that ships with both macOS and Windows Office, so
 * the reader sees the same faces. Calibri and Cambria are left out: they are not on every Mac.
 */

export type ThemeName = 'plain' | 'editorial' | 'night' | 'field' | 'signal' | 'ember';
export const THEME_NAMES: ThemeName[] = ['plain', 'editorial', 'night', 'field', 'signal', 'ember'];

export interface Theme {
  name: ThemeName;
  label: string;
  fonts: { heading: string; body: string; mono: string };
  /** `heading` is optional: a design may set its headings in their own colour. Without it, headings use the ink. */
  colors: { page: string; ink: string; muted: string; accent: string; surface: string; onAccent: string; rule: string; heading?: string };
  /** Point sizes. `min` is the smallest text any format may use. */
  scale: { display: number; title: number; heading: number; body: number; caption: number; min: number; sub?: number };
  /** Inches. */
  margin: number;
  /** The page's paper in twips, when it is not A4 portrait (a landscape page). Undefined is A4 portrait. */
  paper?: { width: number; height: number };
  /** How a table header and a card are drawn: filled, ruled, or plain. */
  surface: 'filled' | 'ruled' | 'plain';
  /** The cover: a coloured panel on the left, a band across the top, a rule, or nothing. */
  cover: 'panel' | 'band' | 'rule' | 'plain';
  /** Numbers in figures and tables: large display figures, or quiet same-size figures. */
  numbers: 'display' | 'quiet';
}

/** Faces that ship with macOS and Windows Office. The fallback is what LibreOffice or a reader uses when a face is missing. */
export const FONT_FALLBACK: Record<string, string> = {
  Arial: 'Liberation Sans',
  'Arial Black': 'Arial',
  Georgia: 'Liberation Serif',
  'Times New Roman': 'Liberation Serif',
  Verdana: 'DejaVu Sans',
  Tahoma: 'DejaVu Sans',
  'Trebuchet MS': 'Arial',
  'Courier New': 'Liberation Mono',
};

export const SAFE_FONTS = Object.keys(FONT_FALLBACK);

export const THEMES: Record<ThemeName, Theme> = {
  plain: {
    name: 'plain',
    label: 'Plain',
    fonts: { heading: 'Arial', body: 'Arial', mono: 'Courier New' },
    colors: { page: '#FFFFFF', ink: '#1A1A1A', muted: '#555555', accent: '#1F4E79', surface: '#EEF3F8', onAccent: '#FFFFFF', rule: '#C9D3DD' },
    scale: { display: 44, title: 32, heading: 22, body: 16, caption: 11, min: 10 },
    margin: 0.7,
    surface: 'ruled',
    cover: 'rule',
    numbers: 'quiet',
  },
  editorial: {
    name: 'editorial',
    label: 'Editorial',
    fonts: { heading: 'Georgia', body: 'Arial', mono: 'Courier New' },
    colors: { page: '#F7F3EA', ink: '#221D17', muted: '#5C5348', accent: '#8A3B1E', surface: '#EFE6D6', onAccent: '#FFFFFF', rule: '#CFC3AE' },
    scale: { display: 48, title: 34, heading: 22, body: 16, caption: 11, min: 10 },
    margin: 0.9,
    surface: 'plain',
    cover: 'plain',
    numbers: 'display',
  },
  night: {
    name: 'night',
    label: 'Night',
    fonts: { heading: 'Trebuchet MS', body: 'Arial', mono: 'Courier New' },
    colors: { page: '#0E1419', ink: '#E6EDF3', muted: '#9AA7B4', accent: '#3DDC97', surface: '#18222B', onAccent: '#0E1419', rule: '#2A3947' },
    scale: { display: 50, title: 34, heading: 22, body: 16, caption: 11, min: 10 },
    margin: 0.6,
    surface: 'filled',
    cover: 'panel',
    numbers: 'display',
  },
  field: {
    name: 'field',
    label: 'Field',
    fonts: { heading: 'Georgia', body: 'Tahoma', mono: 'Courier New' },
    colors: { page: '#FFFFFF', ink: '#14231A', muted: '#4D5E52', accent: '#1E6B3A', surface: '#E4EFE7', onAccent: '#FFFFFF', rule: '#B9CCBF' },
    scale: { display: 46, title: 30, heading: 20, body: 15, caption: 11, min: 10 },
    margin: 0.75,
    surface: 'filled',
    cover: 'band',
    numbers: 'quiet',
  },
  signal: {
    name: 'signal',
    label: 'Signal',
    fonts: { heading: 'Verdana', body: 'Verdana', mono: 'Courier New' },
    colors: { page: '#FFFFFF', ink: '#111111', muted: '#444444', accent: '#B3261E', surface: '#FFFFFF', onAccent: '#FFFFFF', rule: '#111111' },
    scale: { display: 40, title: 30, heading: 20, body: 14, caption: 10, min: 10 },
    margin: 0.5,
    surface: 'ruled',
    cover: 'rule',
    numbers: 'display',
  },
  ember: {
    name: 'ember',
    label: 'Ember',
    fonts: { heading: 'Arial Black', body: 'Arial', mono: 'Courier New' },
    colors: { page: '#FBF8F4', ink: '#2B2320', muted: '#625750', accent: '#B4471C', surface: '#F2E4D8', onAccent: '#FFFFFF', rule: '#D9C7B6' },
    scale: { display: 52, title: 34, heading: 22, body: 16, caption: 11, min: 10 },
    margin: 0.8,
    surface: 'filled',
    cover: 'panel',
    numbers: 'display',
  },
};

/**
 * A theme made from a design: the built-in theme `base` with its fonts and colours replaced where the design gives them.
 * It is not registered in THEMES, so the built-in themes stay as they are.
 */
export function designTheme(base: ThemeName, look: { fonts?: Partial<Theme['fonts']>; colors?: Partial<Theme['colors']> }): Theme {
  const b = THEMES[base];
  const colors = Object.fromEntries(Object.entries(look.colors ?? {}).filter(([, v]) => v !== undefined)) as Partial<Theme['colors']>;
  return { ...b, label: 'Design', fonts: { ...b.fonts, ...look.fonts }, colors: { ...b.colors, ...colors } };
}

export function themeFor(name: ThemeName | undefined): Theme {
  return THEMES[name ?? 'plain'];
}

/**
 * Which faces the reader's machine has. A face that is missing is replaced by its fallback, and the report says so.
 * The check never lets a heading and a body face that differ fall back to the same serif face.
 */
export function resolveFaces(theme: Theme, present: Set<string>): { heading: string; body: string; substituted: string[]; sameFallback: boolean } {
  const substituted: string[] = [];
  const pick = (face: string): string => {
    if (present.has(face)) return face;
    substituted.push(`${face} -> ${FONT_FALLBACK[face] ?? 'default'}`);
    return FONT_FALLBACK[face] ?? face;
  };
  const heading = pick(theme.fonts.heading);
  const body = pick(theme.fonts.body);
  const sameFallback = heading === body && theme.fonts.heading !== theme.fonts.body;
  return { heading, body, substituted, sameFallback };
}
