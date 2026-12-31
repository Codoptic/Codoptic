/**
 * The camera of a still over its shot, and where the crop keeps the subject. Pure, so the exported film (film.ts) and the editor's
 * player (components/costudio/player/cameraTransform.ts) move a picture by the same numbers.
 */
import type { Move, Project, Shot } from './types';

/** How far a still zooms in a move: from 1 to 1 + ZOOM_RANGE over the shot, eased at both ends. */
export const ZOOM_RANGE = 0.2;
/** The zoom held while a still pans or tilts, so there is room to move across it. */
export const PAN_ZOOM = 1.2;

/** Slow at both ends: 0 at the start, 1 at the end. The same curve the export uses (film.ts ease). */
export function ease(p: number): number {
  const q = Math.min(1, Math.max(0, p));
  return (1 - Math.cos(Math.PI * q)) / 2;
}

/** Where the crop keeps the subject, as a share of the picture: 0.5, 0.5 is the centre. A person is kept in the upper third. */
export function focusOf(project: Pick<Project, 'references'>, shot: Pick<Shot, 'references'>): { x: number; y: number } {
  const person = shot.references.some((id) => project.references.find((r) => r.id === id)?.kind === 'person');
  return { x: 0.5, y: person ? 0.33 : 0.5 };
}

export interface CameraStyle {
  /** The CSS transform of the still at this point in its shot. */
  transform: string;
  /** The point the transform grows from: the centre, or the top left for a pan or a tilt. */
  origin: 'center' | 'top left';
}

/**
 * The camera at a point in a shot (0 to 1), in the export's own terms. A push or a pull zooms about the centre. A pan or a tilt holds
 * the picture at PAN_ZOOM and moves its window across it. The window's place on the other axis is kept at the focus, as zoompan's
 * crop is (film.ts: x and y are the focus times the spare picture).
 */
export function cameraStyle(move: Move, progress: number, focus: { x: number; y: number } = { x: 0.5, y: 0.5 }): CameraStyle {
  const e = ease(progress);
  const spare = PAN_ZOOM - 1;
  const none: CameraStyle = { transform: 'none', origin: 'center' };
  switch (move) {
    case 'push_in':
      return { transform: `scale(${num(1 + ZOOM_RANGE * e)})`, origin: 'center' };
    case 'pull_out':
      return { transform: `scale(${num(PAN_ZOOM - ZOOM_RANGE * e)})`, origin: 'center' };
    case 'pan_right':
      return pan(-spare * e, -spare * focus.y);
    case 'pan_left':
      return pan(-spare * (1 - e), -spare * focus.y);
    case 'tilt_down':
      return pan(-spare * focus.x, -spare * e);
    case 'tilt_up':
      return pan(-spare * focus.x, -spare * (1 - e));
    default:
      return none;
  }
}

/** The window of a held zoom moved across: x and y as shares of the frame. */
function pan(x: number, y: number): CameraStyle {
  return { transform: `translate3d(${num(x * 100)}%, ${num(y * 100)}%, 0) scale(${num(PAN_ZOOM)})`, origin: 'top left' };
}

/** A number as CSS wants it: at most two decimals, no trailing zeros. */
function num(v: number): string {
  return String(Number(v.toFixed(2)));
}
