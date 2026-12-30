/**
 * Theme tokens. Each theme differs in character, not only in colour: type pairing, scale, margins and surface style.
 * Fonts are limited to ones Office and LibreOffice ship on most machines, so the reader sees the same faces.
 */

export type ThemeName = 'plain' | 'editorial' | 'night' | 'field' | 'signal';
export const THEME_NAMES: ThemeName[] = ['plain', 'editorial', 'night', 'field', 'signal'];

export interface Theme {
  name: ThemeName;
  label: string;
  /** Font faces. Names must be on the safe list below. */
  fonts: { heading: string; body: string; mono: string };
  colors: { page: string; ink: string; muted: string; accent: string; surface: string; onAccent: string; rule: string };
  /** Point sizes. `min` is the smallest text any format may use. */
  scale: { display: number; title: number; heading: number; body: number; caption: number; min: number };
  /** Inches. */
  margin: number;
  /** How a table header and a card are drawn: filled, ruled, or plain. */
  surface: 'filled' | 'ruled' | 'plain';
}

export const SAFE_FONTS = ['Arial', 'Calibri', 'Cambria', 'Georgia', 'Times New Roman', 'Courier New', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Consolas'];

export const THEMES: Record<ThemeName, Theme> = {
  plain: {
    name: 'plain',
    label: 'Plain',
    fonts: { heading: 'Arial', body: 'Arial', mono: 'Courier New' },
    colors: { page: '#FFFFFF', ink: '#1A1A1A', muted: '#555555', accent: '#1F4E79', surface: '#EEF3F8', onAccent: '#FFFFFF', rule: '#C9D3DD' },
    scale: { display: 44, title: 32, heading: 22, body: 16, caption: 11, min: 10 },
    margin: 0.7,
    surface: 'ruled',
  },
  editorial: {
    name: 'editorial',
    label: 'Editorial',
    fonts: { heading: 'Georgia', body: 'Calibri', mono: 'Courier New' },
    colors: { page: '#F7F3EA', ink: '#221D17', muted: '#5C5348', accent: '#8A3B1E', surface: '#EFE6D6', onAccent: '#FFFFFF', rule: '#CFC3AE' },
    scale: { display: 48, title: 34, heading: 22, body: 16, caption: 11, min: 10 },
    margin: 0.9,
    surface: 'plain',
  },
  night: {
    name: 'night',
    label: 'Night',
    fonts: { heading: 'Trebuchet MS', body: 'Calibri', mono: 'Consolas' },
    colors: { page: '#0E1419', ink: '#E6EDF3', muted: '#9AA7B4', accent: '#3DDC97', surface: '#18222B', onAccent: '#0E1419', rule: '#2A3947' },
    scale: { display: 50, title: 34, heading: 22, body: 16, caption: 11, min: 10 },
    margin: 0.6,
    surface: 'filled',
  },
  field: {
    name: 'field',
    label: 'Field',
    fonts: { heading: 'Cambria', body: 'Calibri', mono: 'Courier New' },
    colors: { page: '#FFFFFF', ink: '#14231A', muted: '#4D5E52', accent: '#1E6B3A', surface: '#E4EFE7', onAccent: '#FFFFFF', rule: '#B9CCBF' },
    scale: { display: 46, title: 30, heading: 20, body: 15, caption: 11, min: 10 },
    margin: 0.75,
    surface: 'filled',
  },
  signal: {
    name: 'signal',
    label: 'Signal',
    fonts: { heading: 'Verdana', body: 'Verdana', mono: 'Consolas' },
    colors: { page: '#FFFFFF', ink: '#111111', muted: '#444444', accent: '#B3261E', surface: '#FFFFFF', onAccent: '#FFFFFF', rule: '#111111' },
    scale: { display: 40, title: 30, heading: 20, body: 14, caption: 10, min: 10 },
    margin: 0.5,
    surface: 'ruled',
  },
};

export function themeFor(name: ThemeName | undefined): Theme {
  return THEMES[name ?? 'plain'];
}
