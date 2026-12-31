/**
 * Canvas mathematics for Codesign: the view is the world point at the top-left of the screen and a zoom.
 * screen = (world - view) * zoom. Pure functions, so the canvas, the tests and the phone share one rule.
 */

export interface Point { x: number; y: number }
export interface Size { w: number; h: number }
export interface Rect { x: number; y: number; w: number; h: number }
export interface View { x: number; y: number; zoom: number }

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 8;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function screenToWorld(view: View, p: Point): Point {
  return { x: p.x / view.zoom + view.x, y: p.y / view.zoom + view.y };
}

export function worldToScreen(view: View, p: Point): Point {
  return { x: (p.x - view.x) * view.zoom, y: (p.y - view.y) * view.zoom };
}

/** Zooms by `factor` keeping the world point under `anchor` where it was. */
export function zoomAt(view: View, anchor: Point, factor: number): View {
  const zoom = clampZoom(view.zoom * factor);
  const world = screenToWorld(view, anchor);
  return { x: world.x - anchor.x / zoom, y: world.y - anchor.y / zoom, zoom };
}

/** Sets an exact zoom (100 per cent is 1) keeping the centre of the viewport fixed. */
export function zoomTo(view: View, viewport: Size, zoom: number): View {
  const next = clampZoom(zoom);
  const centre = screenToWorld(view, { x: viewport.w / 2, y: viewport.h / 2 });
  return { x: centre.x - viewport.w / 2 / next, y: centre.y - viewport.h / 2 / next, zoom: next };
}

/** Moves the content with the hand: a drag of `dx` screen pixels moves the view by the same amount on the screen. */
export function panBy(view: View, delta: { dx: number; dy: number }): View {
  return { x: view.x - delta.dx / view.zoom, y: view.y - delta.dy / view.zoom, zoom: view.zoom };
}

/**
 * Fits a world rectangle inside the viewport with `padding` pixels around it, centred. It does not zoom above 100 per cent
 * unless `enlarge` is set, so a small board is not blown up by a plain Fit.
 */
export function fitRect(rect: Rect, viewport: Size, padding: number, options: { enlarge?: boolean; topRoom?: number } = {}): View {
  // topRoom keeps the top of the screen clear, for a board's name that sits above it.
  const top = options.topRoom ?? 0;
  const availW = Math.max(1, viewport.w - padding * 2);
  const availH = Math.max(1, viewport.h - padding * 2 - top);
  const fitted = Math.min(availW / Math.max(1, rect.w), availH / Math.max(1, rect.h));
  const zoom = clampZoom(options.enlarge ? fitted : Math.min(1, fitted));
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  // The middle of the space below topRoom, so the rect sits centred there.
  const midY = (top + viewport.h) / 2;
  return { x: cx - viewport.w / 2 / zoom, y: cy - midY / zoom, zoom };
}

export interface WheelInput {
  deltaX: number;
  deltaY: number;
  /** A pinch on a trackpad arrives as a wheel event with ctrl held. */
  ctrlKey: boolean;
  anchor: Point;
}

/** A wheel or two-finger scroll pans; a pinch (ctrl plus wheel) zooms about the pointer. */
export function wheelToView(view: View, input: WheelInput): View {
  if (input.ctrlKey) return zoomAt(view, input.anchor, Math.exp(-input.deltaY * 0.004));
  return { x: view.x + input.deltaX / view.zoom, y: view.y + input.deltaY / view.zoom, zoom: view.zoom };
}
