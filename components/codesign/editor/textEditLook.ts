/**
 * The look of the words while they are being edited: the element's own family, size at this zoom, weight, colour, line height
 * and alignment, on the background the board draws behind them. Only the outline is the editor's. Pure, so it is tested
 * without a browser, and it never reads the app theme, because a board is drawn in its own colours.
 */
import type { CSSProperties } from 'react';
import type { DesignElement } from '@/lib/codesign/types';

/** What the canvas measured for the element: its family, size and colours as the browser computes them. */
export interface MeasuredWords {
  size?: number;
  colour?: string;
  font?: string;
  behind?: string;
}

const HEADING = /^(h[1-6]|strong|b)$/;

export function editingLook(el: DesignElement, box: MeasuredWords, zoom: number): CSSProperties {
  const s = el.style;
  const size = box.size ?? (parseFloat(s['font-size'] ?? '') || 16);
  return {
    fontFamily: box.font,
    fontSize: `${Math.round(size * zoom * 100) / 100}px`,
    fontWeight: s['font-weight'] ?? (HEADING.test(el.tag) ? '700' : '400'),
    fontStyle: s['font-style'] ?? 'normal',
    letterSpacing: s['letter-spacing'] ?? 'normal',
    lineHeight: s['line-height'] ?? 'normal',
    textAlign: (s['text-align'] as CSSProperties['textAlign']) ?? 'start',
    color: box.colour,
    background: box.behind ?? 'transparent',
    whiteSpace: 'pre-wrap',
    margin: 0,
    padding: 0,
  };
}
