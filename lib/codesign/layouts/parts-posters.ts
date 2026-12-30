/**
 * Drawing parts for posters and social boards: 24 line icons in the same stroke weight as parts.ts, and four drawn
 * motifs for one large illustration (sun and waves, stacked shapes, a plant, a bicycle wheel). Every part draws in theme
 * colour tokens, so a theme change recolours the whole board. Motifs use only circles and paths, which the allow-list keeps.
 */
import { colour, el, px } from './build';
import type { Style } from './build';
import type { DesignElement, DesignNode } from '../types';
import { STROKE } from './parts';

type Shape =
  | { t: 'path'; d: string }
  | { t: 'rect'; x: number; y: number; w: number; h: number; rx?: number }
  | { t: 'circle'; cx: number; cy: number; r: number };

/** 24 icons on a 24-unit grid, none of them in parts.ts. Each is one list of shapes drawn with the shared stroke. */
export const POSTER_ICONS: Record<string, Shape[]> = {
  ticket: [{ t: 'path', d: 'M3 7h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4z' }, { t: 'path', d: 'M14 7v2M14 11v2M14 15v2' }],
  tag: [{ t: 'path', d: 'M3 12V4h8l10 10-8 8z' }, { t: 'circle', cx: 7.5, cy: 8.5, r: 1.5 }],
  percent: [{ t: 'circle', cx: 7, cy: 7, r: 2.5 }, { t: 'circle', cx: 17, cy: 17, r: 2.5 }, { t: 'path', d: 'M19 5L5 19' }],
  bike: [{ t: 'circle', cx: 6, cy: 16, r: 4 }, { t: 'circle', cx: 18, cy: 16, r: 4 }, { t: 'path', d: 'M6 16l4-7h6l2 7M10 9l3 7h-6M16 9h-2' }],
  wave: [{ t: 'path', d: 'M2 9c2.5-2.5 5-2.5 7.5 0s5 2.5 7.5 0 3-2 5.5-.5' }, { t: 'path', d: 'M2 15c2.5-2.5 5-2.5 7.5 0s5 2.5 7.5 0 3-2 5.5-.5' }],
  plant: [{ t: 'path', d: 'M12 21v-9' }, { t: 'path', d: 'M12 12c0-4-3-6-7-6 0 4 3 6 7 6z' }, { t: 'path', d: 'M12 14c0-3.5 2.6-5.5 6.5-5.5 0 3.5-2.6 5.5-6.5 5.5z' }],
  drop: [{ t: 'path', d: 'M12 3s-6.5 7.2-6.5 11.5a6.5 6.5 0 0 0 13 0C18.5 10.2 12 3 12 3z' }],
  music: [{ t: 'path', d: 'M9 18V5l11-2v13' }, { t: 'circle', cx: 6, cy: 18, r: 3 }, { t: 'circle', cx: 17, cy: 16, r: 3 }],
  bread: [{ t: 'path', d: 'M4 11a8 6 0 0 1 16 0v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z' }, { t: 'path', d: 'M8 9l2 4M12 8l1 5M16 9l-1 4' }],
  flag: [{ t: 'path', d: 'M5 21V4' }, { t: 'path', d: 'M5 4h12l-2.5 4 2.5 4H5' }],
  mic: [{ t: 'rect', x: 9, y: 3, w: 6, h: 11, rx: 3 }, { t: 'path', d: 'M5 11a7 7 0 0 0 14 0M12 18v3' }],
  hourglass: [{ t: 'path', d: 'M6 3h12M6 21h12' }, { t: 'path', d: 'M7 3c0 5 10 5 10 9s-10 4-10 9M17 3c0 5-10 5-10 9s10 4 10 9' }],
  bell: [{ t: 'path', d: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4z' }, { t: 'path', d: 'M10 21h4' }],
  megaphone: [{ t: 'path', d: 'M4 10v4h3l8 4V6L7 10z' }, { t: 'path', d: 'M18 9a4 4 0 0 1 0 6' }],
  gift: [{ t: 'rect', x: 3, y: 9, w: 18, h: 4 }, { t: 'path', d: 'M5 13v8h14v-8M12 9v12' }, { t: 'path', d: 'M12 9c-2-4-6-4-6-1.5S9 9 12 9zM12 9c2-4 6-4 6-1.5S15 9 12 9z' }],
  map: [{ t: 'path', d: 'M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z' }, { t: 'path', d: 'M9 4v14M15 6v14' }],
  person: [{ t: 'circle', cx: 12, cy: 8, r: 4 }, { t: 'path', d: 'M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7' }],
  coffee: [{ t: 'path', d: 'M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z' }, { t: 'path', d: 'M17 10h1.5a2.5 2.5 0 0 1 0 5H17' }, { t: 'path', d: 'M7 2v2M11 2v2M15 2v2' }],
  sprout: [{ t: 'path', d: 'M12 21v-8' }, { t: 'path', d: 'M12 13c0-4 2.5-6.5 7-6.5 0 4-2.5 6.5-7 6.5z' }, { t: 'path', d: 'M12 15c0-3-2-5-5.5-5 0 3 2 5 5.5 5z' }],
  cloud: [{ t: 'path', d: 'M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 11a3.5 3.5 0 0 0 1 7z' }],
  lock: [{ t: 'rect', x: 5, y: 11, w: 14, h: 10, rx: 2 }, { t: 'path', d: 'M8 11V8a4 4 0 0 1 8 0v3' }],
  pen: [{ t: 'path', d: 'M4 20l4-1L19 8l-3-3L5 16z' }, { t: 'path', d: 'M14 7l3 3' }],
  key: [{ t: 'circle', cx: 8, cy: 12, r: 4 }, { t: 'path', d: 'M12 12h9M18 12v3M21 12v2' }],
  ruler: [{ t: 'path', d: 'M3 17L17 3l4 4L7 21z' }, { t: 'path', d: 'M7 13l2 2M10 10l2 2M13 7l2 2' }],
};

export const POSTER_ICON_NAMES = Object.keys(POSTER_ICONS);

/** One line icon in the shared stroke: a square SVG on the 24-unit grid. Unknown names fall back to a ticket. */
export function posterIcon(id: string, name: string, o: { size: number; colourName?: string }): DesignElement {
  const shapes = POSTER_ICONS[name] ?? POSTER_ICONS.ticket!;
  const stroke = colour(o.colourName ?? 'ink');
  const style: Style = { width: px(o.size), height: px(o.size), 'flex-shrink': '0', display: 'block', overflow: 'visible' };
  const children: DesignNode[] = shapes.map((s, i) => {
    const sid = `${id}-${i}`;
    const draw: Style = { fill: 'none', stroke, 'stroke-width': String(STROKE), 'stroke-linecap': 'round' };
    if (s.t === 'path') return el(sid, 'path', draw, [], { d: s.d });
    if (s.t === 'circle') return el(sid, 'circle', draw, [], { cx: String(s.cx), cy: String(s.cy), r: String(s.r) });
    return el(sid, 'rect', draw, [], { x: String(s.x), y: String(s.y), width: String(s.w), height: String(s.h), rx: String(s.rx ?? 0) });
  });
  return el(id, 'svg', style, children, { viewBox: '0 0 24 24' });
}

/**
 * The largest size, at most `cap`, at which `text` wraps into a box of `w` by `h`. Short words grow to the cap, so a board with
 * little content still fills its room. Width per character is estimated at 0.52 em, which holds for the theme faces.
 */
export function fitSize(text: string, w: number, h: number, cap: number, lineHeight = 1.1): number {
  const words_ = text.split(/\s+/).filter(Boolean);
  for (let size = Math.floor(cap); size >= 24; size -= 2) {
    const perLine = Math.max(1, Math.floor(w / (size * 0.52)));
    let lines = 1;
    let cur = 0;
    for (const word of words_) {
      const need = cur === 0 ? word.length : cur + 1 + word.length;
      if (need > perLine && cur > 0) {
        lines += 1;
        cur = word.length;
      } else cur = need;
    }
    if (lines * size * lineHeight <= h) return size;
  }
  return 24;
}

/** The four motifs a poster illustration can take. Anything else draws the sun. */
export const MOTIFS = ['sun', 'stack', 'plant', 'wheel'] as const;
export type Motif = (typeof MOTIFS)[number];

/** One large illustration on a 1000 by 1000 grid, drawn in theme colours. `size` is its width and height in px. */
export function motif(id: string, which: string, size: number): DesignElement {
  const m: Motif = (MOTIFS as readonly string[]).includes(which) ? (which as Motif) : 'sun';
  const kids: DesignNode[] = [];
  const fill = (name: string) => ({ fill: colour(name) });
  const add = (s: Shape & { fillName?: string; strokeName?: string; sw?: number }, key: string, paint: Style) => {
    if (s.t === 'path') kids.push(el(`${id}-${key}`, 'path', paint, [], { d: s.d }));
    else if (s.t === 'circle') kids.push(el(`${id}-${key}`, 'circle', paint, [], { cx: String(s.cx), cy: String(s.cy), r: String(s.r) }));
    else kids.push(el(`${id}-${key}`, 'rect', paint, [], { x: String(s.x), y: String(s.y), width: String(s.w), height: String(s.h), rx: String(s.rx ?? 0) }));
  };
  if (m === 'sun') {
    add({ t: 'circle', cx: 500, cy: 360, r: 230 }, 'sun', fill('accent-2'));
    add({ t: 'path', d: 'M0 560 C 120 480 240 480 360 560 S 600 640 720 560 S 900 480 1000 540 L1000 1000 L0 1000 Z' }, 'wave-a', fill('accent'));
    add({ t: 'path', d: 'M0 700 C 130 630 260 630 380 700 S 630 770 760 700 S 920 640 1000 690 L1000 1000 L0 1000 Z' }, 'wave-b', fill('accent-3'));
    add({ t: 'path', d: 'M0 840 C 150 780 300 780 430 840 S 700 900 840 840 S 960 800 1000 820 L1000 1000 L0 1000 Z' }, 'wave-c', fill('ink'));
  } else if (m === 'stack') {
    add({ t: 'rect', x: 120, y: 620, w: 760, h: 240 }, 'base', fill('accent'));
    add({ t: 'rect', x: 230, y: 400, w: 540, h: 220 }, 'mid', fill('accent-2'));
    add({ t: 'circle', cx: 500, cy: 250, r: 150 }, 'top', fill('accent-3'));
    add({ t: 'path', d: 'M120 880 L880 880 L880 920 L120 920 Z' }, 'floor', fill('ink'));
  } else if (m === 'plant') {
    add({ t: 'rect', x: 330, y: 700, w: 340, h: 220, rx: 18 }, 'pot', fill('accent-3'));
    add({ t: 'path', d: 'M500 700 C 500 500 500 380 500 170' }, 'stem', { fill: 'none', stroke: colour('ink'), 'stroke-width': '18', 'stroke-linecap': 'round' });
    add({ t: 'path', d: 'M500 480 C 380 470 260 400 240 250 C 380 240 480 320 500 480 Z' }, 'leaf-l', fill('accent'));
    add({ t: 'path', d: 'M500 360 C 600 350 740 280 760 120 C 620 130 520 220 500 360 Z' }, 'leaf-r', fill('accent-2'));
  } else {
    add({ t: 'circle', cx: 500, cy: 440, r: 330 }, 'tyre', { fill: 'none', stroke: colour('ink'), 'stroke-width': '40' });
    add({ t: 'circle', cx: 500, cy: 440, r: 290 }, 'rim', { fill: 'none', stroke: colour('accent'), 'stroke-width': '12' });
    add({ t: 'path', d: 'M500 440 L500 130 M500 440 L782 603 M500 440 L218 603 M500 440 L790 280 M500 440 L210 280 M500 440 L500 750' }, 'spokes', { fill: 'none', stroke: colour('muted'), 'stroke-width': '8' });
    add({ t: 'circle', cx: 500, cy: 440, r: 48 }, 'hub', fill('accent-2'));
    add({ t: 'path', d: 'M40 900 L960 900 L960 940 L40 940 Z' }, 'ground', fill('ink'));
  }
  return el(id, 'svg', { width: px(size), height: px(size), display: 'block', 'flex-shrink': '0' }, kids, { viewBox: '0 0 1000 1000' });
}
