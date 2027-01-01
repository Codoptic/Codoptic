/** Pure view maths for the diagram canvas. A scene point p is drawn at pixel `viewport.x + scale * p`. */

export type Box = { x: number; y: number; width: number; height: number };
export interface View {
  x: number;
  y: number;
  scale: number;
}
export interface Size {
  w: number;
  h: number;
}

/** Margin, in scene units, around the picture when it is fitted. */
export const FIT_PAD = 32;
export const MIN_SCALE = 0.02;
export const MAX_SCALE = 5;
/** Fit never enlarges a small picture past this, so a three-box diagram is not blown up. */
const MAX_FIT_SCALE = 1.5;

/** The area the picture occupies: the layout's box grown to the geometry actually drawn, so dragged nodes and bent edges are in view. */
export function unionBox(a: Box, b: Box | null): Box {
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/** The view that shows the whole picture, centred, with a margin. A picture too large for MIN_SCALE still starts whole, at that floor. */
export function fitViewport(frame: Box, size: Size): View {
  const fit = Math.min(MAX_FIT_SCALE, Math.min(size.w / (frame.width + FIT_PAD * 2), size.h / (frame.height + FIT_PAD * 2)) * 0.92);
  const scale = Math.max(MIN_SCALE, fit);
  return {
    x: size.w / 2 - (frame.x + frame.width / 2) * scale,
    y: size.h / 2 - (frame.y + frame.height / 2) * scale,
    scale,
  };
}

/** The smallest zoom at which a document's labels are read at once when it opens. */
export const READABLE_SCALE = 0.75;
/** Narrower than this, a document opens fitted to the window (a phone). */
export const PHONE_WIDTH = 600;

/**
 * The view a document opens at: on its first group, at a size its labels can be read at. Fit still shows everything.
 * With no group, it is the whole picture.
 */
export function openingViewport(frame: Box, size: Size, firstGroup: Box | null): View {
  const whole = fitViewport(frame, size);
  // A picture that already reads at a readable size opens fitted, as it always has. So does any picture on a phone-width
  // screen: a first group at 75% there cuts nodes off at both edges, and the whole picture is one pinch away.
  if (!firstGroup || whole.scale >= READABLE_SCALE || size.w < PHONE_WIDTH) return whole;
  const fit = fitViewport(firstGroup, size).scale;
  const scale = Math.min(MAX_SCALE, Math.max(READABLE_SCALE, fit));
  return {
    x: size.w / 2 - (firstGroup.x + firstGroup.width / 2) * scale,
    y: size.h / 2 - (firstGroup.y + firstGroup.height / 2) * scale,
    scale,
  };
}

/** Zooms about a point on screen, so the picture under that point stays under it. */
export function zoomAbout(view: View, nextScale: number, anchor: { x: number; y: number }): View {
  const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
  const k = scale / view.scale;
  return { x: anchor.x - (anchor.x - view.x) * k, y: anchor.y - (anchor.y - view.y) * k, scale };
}

/** The canvas changed size (a panel opened, the window moved): keep the same part of the picture in the middle, at the same zoom. */
export function keepCentre(view: View, from: Size, to: Size): View {
  const cx = (from.w / 2 - view.x) / view.scale;
  const cy = (from.h / 2 - view.y) / view.scale;
  return { x: to.w / 2 - cx * view.scale, y: to.h / 2 - cy * view.scale, scale: view.scale };
}
