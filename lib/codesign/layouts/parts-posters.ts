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
 * little content still fills its room. Width per character is estimated at 0.6 em, which is wider than the theme faces, so a word never breaks.
 */
export function fitSize(text: string, w: number, h: number, cap: number, lineHeight = 1.1): number {
  const words_ = text.split(/\s+/).filter(Boolean);
  for (let size = Math.floor(cap); size >= 24; size -= 2) {
    const perLine = Math.max(1, Math.floor(w / (size * 0.6)));
    // A single word wider than the line would break mid-word, so this size is too big.
    if (words_.some((word) => word.length > perLine)) continue;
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

/** The drawings a poster can take: four abstract ones and eight for common events. Anything else draws the sun. */
export const MOTIFS = ['sun', 'stack', 'plant', 'wheel', 'music', 'food', 'sport', 'market', 'talk', 'garden', 'sea', 'winter'] as const;
export type Motif = (typeof MOTIFS)[number];

type Adder = (s: Shape, key: string, paint: Style) => void;

const solid = (name: string): Style => ({ fill: colour(name) });
const line = (name: string, width: number): Style => ({ fill: 'none', stroke: colour(name), 'stroke-width': String(width), 'stroke-linecap': 'round' });

/** Each drawing on a 1000 by 1000 grid: a few large shapes in theme colours, with no words and no gradients. */
const DRAWINGS: Record<Motif, (add: Adder) => void> = {
  sun(add) {
    add({ t: 'circle', cx: 500, cy: 360, r: 230 }, 'sun', solid('accent-2'));
    add({ t: 'path', d: 'M0 560 C 120 480 240 480 360 560 S 600 640 720 560 S 900 480 1000 540 L1000 1000 L0 1000 Z' }, 'wave-a', solid('accent'));
    add({ t: 'path', d: 'M0 700 C 130 630 260 630 380 700 S 630 770 760 700 S 920 640 1000 690 L1000 1000 L0 1000 Z' }, 'wave-b', solid('accent-3'));
    add({ t: 'path', d: 'M0 840 C 150 780 300 780 430 840 S 700 900 840 840 S 960 800 1000 820 L1000 1000 L0 1000 Z' }, 'wave-c', solid('ink'));
  },
  stack(add) {
    add({ t: 'rect', x: 120, y: 620, w: 760, h: 240 }, 'base', solid('accent'));
    add({ t: 'rect', x: 230, y: 400, w: 540, h: 220 }, 'mid', solid('accent-2'));
    add({ t: 'circle', cx: 500, cy: 250, r: 150 }, 'top', solid('accent-3'));
    add({ t: 'path', d: 'M120 880 L880 880 L880 920 L120 920 Z' }, 'floor', solid('ink'));
  },
  plant(add) {
    add({ t: 'rect', x: 330, y: 700, w: 340, h: 220, rx: 18 }, 'pot', solid('accent-3'));
    add({ t: 'path', d: 'M500 700 C 500 500 500 380 500 170' }, 'stem', line('ink', 18));
    add({ t: 'path', d: 'M500 480 C 380 470 260 400 240 250 C 380 240 480 320 500 480 Z' }, 'leaf-l', solid('accent'));
    add({ t: 'path', d: 'M500 360 C 600 350 740 280 760 120 C 620 130 520 220 500 360 Z' }, 'leaf-r', solid('accent-2'));
  },
  wheel(add) {
    add({ t: 'circle', cx: 500, cy: 440, r: 330 }, 'tyre', { fill: 'none', stroke: colour('ink'), 'stroke-width': '40' });
    add({ t: 'circle', cx: 500, cy: 440, r: 290 }, 'rim', { fill: 'none', stroke: colour('accent'), 'stroke-width': '12' });
    add({ t: 'path', d: 'M500 440 L500 130 M500 440 L782 603 M500 440 L218 603 M500 440 L790 280 M500 440 L210 280 M500 440 L500 750' }, 'spokes', { fill: 'none', stroke: colour('muted'), 'stroke-width': '8' });
    add({ t: 'circle', cx: 500, cy: 440, r: 48 }, 'hub', solid('accent-2'));
    add({ t: 'path', d: 'M40 900 L960 900 L960 940 L40 940 Z' }, 'ground', solid('ink'));
  },
  music(add) {
    add({ t: 'circle', cx: 330, cy: 730, r: 150 }, 'head-a', solid('accent'));
    add({ t: 'circle', cx: 690, cy: 600, r: 150 }, 'head-b', solid('accent-2'));
    add({ t: 'path', d: 'M470 730 L470 200 L830 110 L830 600' }, 'stems', line('ink', 40));
    add({ t: 'path', d: 'M470 200 L830 110 L830 240 L470 330 Z' }, 'beam', solid('ink'));
    add({ t: 'path', d: 'M60 920 L940 920 L940 960 L60 960 Z' }, 'stage', solid('accent-3'));
  },
  food(add) {
    add({ t: 'circle', cx: 500, cy: 600, r: 400 }, 'plate', solid('accent-3'));
    add({ t: 'circle', cx: 500, cy: 600, r: 290 }, 'plate-inner', solid('paper'));
    add({ t: 'path', d: 'M380 430 C 340 340 420 300 380 200' }, 'steam-a', line('ink', 24));
    add({ t: 'path', d: 'M500 410 C 460 320 540 280 500 170' }, 'steam-b', line('ink', 24));
    add({ t: 'path', d: 'M620 430 C 580 340 660 300 620 200' }, 'steam-c', line('ink', 24));
    add({ t: 'path', d: 'M390 560 C 430 500 570 500 610 560 C 570 640 430 640 390 560 Z' }, 'bowl', solid('accent'));
  },
  sport(add) {
    add({ t: 'circle', cx: 500, cy: 500, r: 380 }, 'ball', solid('accent-2'));
    add({ t: 'path', d: 'M500 120 C 380 300 380 700 500 880' }, 'seam-a', line('ink', 28));
    add({ t: 'path', d: 'M500 120 C 620 300 620 700 500 880' }, 'seam-b', line('ink', 28));
    add({ t: 'path', d: 'M140 420 C 320 470 680 470 860 420' }, 'seam-c', line('ink', 28));
    add({ t: 'path', d: 'M140 580 C 320 530 680 530 860 580' }, 'seam-d', line('ink', 28));
  },
  market(add) {
    add({ t: 'rect', x: 120, y: 240, w: 190, h: 170 }, 'stripe-a', solid('accent'));
    add({ t: 'rect', x: 310, y: 240, w: 190, h: 170 }, 'stripe-b', solid('paper'));
    add({ t: 'rect', x: 500, y: 240, w: 190, h: 170 }, 'stripe-c', solid('accent'));
    add({ t: 'rect', x: 690, y: 240, w: 190, h: 170 }, 'stripe-d', solid('paper'));
    add({ t: 'circle', cx: 215, cy: 410, r: 95 }, 'scallop-a', solid('accent'));
    add({ t: 'circle', cx: 405, cy: 410, r: 95 }, 'scallop-b', solid('paper'));
    add({ t: 'circle', cx: 595, cy: 410, r: 95 }, 'scallop-c', solid('accent'));
    add({ t: 'circle', cx: 785, cy: 410, r: 95 }, 'scallop-d', solid('paper'));
    add({ t: 'rect', x: 150, y: 500, w: 700, h: 380 }, 'shop', solid('surface'));
    add({ t: 'rect', x: 360, y: 620, w: 280, h: 200 }, 'basket', solid('accent-2'));
    add({ t: 'circle', cx: 420, cy: 600, r: 50 }, 'fruit-a', solid('accent-3'));
    add({ t: 'circle', cx: 500, cy: 585, r: 50 }, 'fruit-b', solid('accent'));
    add({ t: 'circle', cx: 580, cy: 600, r: 50 }, 'fruit-c', solid('accent-3'));
    add({ t: 'rect', x: 60, y: 880, w: 880, h: 40 }, 'kerb', solid('ink'));
  },
  talk(add) {
    add({ t: 'rect', x: 120, y: 180, w: 520, h: 330, rx: 60 }, 'bubble-a', solid('accent'));
    add({ t: 'path', d: 'M220 510 L200 640 L360 510 Z' }, 'tail-a', solid('accent'));
    add({ t: 'rect', x: 380, y: 420, w: 500, h: 330, rx: 60 }, 'bubble-b', solid('accent-2'));
    add({ t: 'path', d: 'M760 750 L800 880 L640 750 Z' }, 'tail-b', solid('accent-2'));
    add({ t: 'circle', cx: 530, cy: 585, r: 26 }, 'dot-a', solid('paper'));
    add({ t: 'circle', cx: 630, cy: 585, r: 26 }, 'dot-b', solid('paper'));
    add({ t: 'circle', cx: 730, cy: 585, r: 26 }, 'dot-c', solid('paper'));
  },
  garden(add) {
    add({ t: 'rect', x: 330, y: 700, w: 340, h: 220, rx: 18 }, 'pot', solid('accent-3'));
    add({ t: 'path', d: 'M500 700 L500 360' }, 'stem', line('ink', 18));
    add({ t: 'circle', cx: 500, cy: 200, r: 80 }, 'petal-a', solid('accent-2'));
    add({ t: 'circle', cx: 420, cy: 265, r: 80 }, 'petal-b', solid('accent-2'));
    add({ t: 'circle', cx: 580, cy: 265, r: 80 }, 'petal-c', solid('accent-2'));
    add({ t: 'circle', cx: 500, cy: 300, r: 80 }, 'petal-d', solid('accent-2'));
    add({ t: 'circle', cx: 500, cy: 255, r: 60 }, 'centre', solid('accent'));
    add({ t: 'path', d: 'M500 540 C 380 530 300 460 290 380 C 390 380 480 440 500 540 Z' }, 'leaf-l', solid('accent'));
    add({ t: 'path', d: 'M500 460 C 600 450 690 390 710 320 C 610 320 520 370 500 460 Z' }, 'leaf-r', solid('accent-2'));
  },
  sea(add) {
    add({ t: 'path', d: 'M480 160 L480 640 L240 640 Z' }, 'sail-a', solid('accent-2'));
    add({ t: 'path', d: 'M530 260 L530 640 L760 640 Z' }, 'sail-b', solid('accent'));
    add({ t: 'path', d: 'M160 660 L840 660 L760 760 L240 760 Z' }, 'hull', solid('ink'));
    add({ t: 'path', d: 'M0 820 C 120 780 240 780 360 820 S 600 860 720 820 S 920 780 1000 820 L1000 1000 L0 1000 Z' }, 'wave-a', solid('accent-3'));
    add({ t: 'path', d: 'M0 900 C 150 860 300 860 450 900 S 750 940 1000 900 L1000 1000 L0 1000 Z' }, 'wave-b', solid('ink'));
  },
  winter(add) {
    add({ t: 'circle', cx: 500, cy: 720, r: 190 }, 'body-low', solid('accent-3'));
    add({ t: 'circle', cx: 500, cy: 470, r: 140 }, 'body-high', solid('accent-3'));
    add({ t: 'rect', x: 380, y: 160, w: 240, h: 110 }, 'hat', solid('ink'));
    add({ t: 'rect', x: 330, y: 265, w: 340, h: 30 }, 'brim', solid('ink'));
    add({ t: 'circle', cx: 460, cy: 440, r: 18 }, 'eye-a', solid('ink'));
    add({ t: 'circle', cx: 540, cy: 440, r: 18 }, 'eye-b', solid('ink'));
    add({ t: 'path', d: 'M500 480 L590 505 L500 520 Z' }, 'nose', solid('accent'));
    add({ t: 'circle', cx: 150, cy: 200, r: 20 }, 'flake-a', solid('accent'));
    add({ t: 'circle', cx: 850, cy: 170, r: 20 }, 'flake-b', solid('accent'));
    add({ t: 'circle', cx: 120, cy: 520, r: 20 }, 'flake-c', solid('accent'));
    add({ t: 'circle', cx: 880, cy: 480, r: 20 }, 'flake-d', solid('accent'));
    add({ t: 'path', d: 'M0 900 C 200 870 400 870 500 900 S 800 930 1000 900 L1000 1000 L0 1000 Z' }, 'snow', solid('surface'));
  },
};

/** One drawing on a 1000 by 1000 grid, drawn in theme colours. `size` is its width and height in px. */
export function motif(id: string, which: string, size: number): DesignElement {
  const m: Motif = (MOTIFS as readonly string[]).includes(which) ? (which as Motif) : 'sun';
  const kids: DesignNode[] = [];
  const add: Adder = (s, key, paint) => {
    if (s.t === 'path') kids.push(el(`${id}-${key}`, 'path', paint, [], { d: s.d }));
    else if (s.t === 'circle') kids.push(el(`${id}-${key}`, 'circle', paint, [], { cx: String(s.cx), cy: String(s.cy), r: String(s.r) }));
    else kids.push(el(`${id}-${key}`, 'rect', paint, [], { x: String(s.x), y: String(s.y), width: String(s.w), height: String(s.h), rx: String(s.rx ?? 0) }));
  };
  DRAWINGS[m](add);
  return el(id, 'svg', { width: px(size), height: px(size), display: 'block', 'flex-shrink': '0' }, kids, { viewBox: '0 0 1000 1000' });
}
