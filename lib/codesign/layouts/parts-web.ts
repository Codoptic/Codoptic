/**
 * Line icons for the web, phone and dashboard families. Each one is drawn on the same 24-unit grid and takes the shared
 * stroke weight from parts.ts (icon() applies it), so these read as one set with the icons already in parts.ts.
 * Shapes are the same three kinds: a path, a rect or a circle. Nothing here is a picture or a glyph from a font.
 */

/** One drawn shape on the 24-unit grid. */
export type IconShape =
  | { t: 'path'; d: string }
  | { t: 'rect'; x: number; y: number; w: number; h: number; rx?: number }
  | { t: 'circle'; cx: number; cy: number; r: number };

export const WEB_ICONS: Record<string, IconShape[]> = {
  menu: [{ t: 'path', d: 'M4 7h16M4 12h16M4 17h16' }],
  close: [{ t: 'path', d: 'M6 6l12 12M18 6L6 18' }],
  user: [{ t: 'circle', cx: 12, cy: 8, r: 4 }, { t: 'path', d: 'M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7' }],
  bell: [{ t: 'path', d: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z' }, { t: 'path', d: 'M10 21h4' }],
  'chevron-right': [{ t: 'path', d: 'M9 6l6 6-6 6' }],
  'chevron-down': [{ t: 'path', d: 'M6 9l6 6 6-6' }],
  lock: [{ t: 'rect', x: 5, y: 11, w: 14, h: 10, rx: 2 }, { t: 'path', d: 'M8 11V8a4 4 0 0 1 8 0v3' }],
  message: [{ t: 'path', d: 'M4 5h16v11H9l-5 4V5z' }],
  send: [{ t: 'path', d: 'M21 3L10 14' }, { t: 'path', d: 'M21 3l-7 18-4-7-7-4z' }],
  'trend-up': [{ t: 'path', d: 'M3 17l6-6 4 4 8-8' }, { t: 'path', d: 'M15 7h6v6' }],
  'trend-down': [{ t: 'path', d: 'M3 7l6 6 4-4 8 8' }, { t: 'path', d: 'M15 17h6v-6' }],
  alert: [{ t: 'path', d: 'M12 4l9 16H3z' }, { t: 'path', d: 'M12 10v4M12 17h.01' }],
  info: [{ t: 'circle', cx: 12, cy: 12, r: 9 }, { t: 'path', d: 'M12 11v6M12 7.5h.01' }],
  filter: [{ t: 'path', d: 'M4 6h16M7 12h10M10 18h4' }],
  list: [{ t: 'path', d: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01' }],
  grid: [
    { t: 'rect', x: 4, y: 4, w: 6, h: 6, rx: 1 },
    { t: 'rect', x: 14, y: 4, w: 6, h: 6, rx: 1 },
    { t: 'rect', x: 4, y: 14, w: 6, h: 6, rx: 1 },
    { t: 'rect', x: 14, y: 14, w: 6, h: 6, rx: 1 },
  ],
  wallet: [{ t: 'rect', x: 3, y: 7, w: 18, h: 13, rx: 2 }, { t: 'path', d: 'M3 11h18M16 15h2' }],
  download: [{ t: 'path', d: 'M12 4v11M7 10l5 5 5-5' }, { t: 'path', d: 'M4 20h16' }],
  pencil: [{ t: 'path', d: 'M4 20h4L19 9l-4-4L4 16z' }, { t: 'path', d: 'M14 6l4 4' }],
  trash: [{ t: 'path', d: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13' }],
  share: [
    { t: 'circle', cx: 18, cy: 5, r: 2.5 },
    { t: 'circle', cx: 6, cy: 12, r: 2.5 },
    { t: 'circle', cx: 18, cy: 19, r: 2.5 },
    { t: 'path', d: 'M8.2 10.8l7.6-4.6M8.2 13.2l7.6 4.6' },
  ],
  image: [{ t: 'rect', x: 3, y: 4, w: 18, h: 16, rx: 2 }, { t: 'circle', cx: 9, cy: 10, r: 2 }, { t: 'path', d: 'M21 16l-5-5L5 20' }],
  'check-circle': [{ t: 'circle', cx: 12, cy: 12, r: 9 }, { t: 'path', d: 'M8 12.5l2.7 2.7L16 9.5' }],
  logout: [{ t: 'path', d: 'M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4' }, { t: 'path', d: 'M15 8l4 4-4 4M19 12H9' }],
};

/** The names of the web icons, in the order they are defined. */
export const WEB_ICON_NAMES = Object.keys(WEB_ICONS);
