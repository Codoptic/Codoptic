/**
 * The camera a clip shot gets, and how a shot longer than its clip is filled. Pure: the exported film (film.ts) and the editor's
 * player (components/costudio/player) both ask here, so the two show the same move.
 *
 * A clip is made about 4.9 seconds long at most. A shot can be up to 20 seconds. The rest of the shot (the tail) is filled in one of
 * two ways, and the person is told which: when the person chose a move, that move runs over the whole shot, so the clip moves as
 * the chosen move says; when the shot has "Fixed camera", the clip plays as it was made and its last frame pushes in slowly over the
 * tail, so the tail never freezes.
 */
import type { Move } from './types';

/** Shorter tails than this are not worth filling, and are counted as no tail (a clip that is the shot's length). */
export const TAIL_MIN_SECONDS = 0.05;

/** How far a clip's last frame pushes in over a tail when the shot has no camera move of its own. */
export const TAIL_MOVE: Move = 'push_in';

/** The seconds of a shot that its clip does not cover: zero when the clip is as long as the shot. */
export function clipTailOf(clipSeconds: number, shotSeconds: number): number {
  const tail = shotSeconds - clipSeconds;
  return tail > TAIL_MIN_SECONDS ? Math.round(tail * 1000) / 1000 : 0;
}

export interface ClipCamera {
  /** The move to show: the chosen one, or the tail's slow push in. */
  move: Move;
  /** How far through that move the film is, 0 to 1, at a point in the shot. */
  progress: number;
}

/**
 * The move the film really uses for a shot's picture. A clip made with a steady camera gets the shot's chosen move. An older clip
 * already has its move in its words, so it holds (the film, the preview and the editor's words all call this one function).
 * A still gets the shot's move. `clip` is null for a still.
 */
export function filmMoveFor(shotMove: Move, clip: { steady: boolean } | null): Move {
  return clip && !clip.steady ? 'hold' : shotMove;
}

/** The camera of a clip at a point in its shot (local seconds from the shot's start). */
export function clipCameraOf(move: Move, clipSeconds: number, shotSeconds: number, local: number): ClipCamera {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const tail = clipTailOf(clipSeconds, shotSeconds);
  if (tail === 0 || move !== 'hold') {
    return { move, progress: shotSeconds > 0 ? clamp(local / shotSeconds) : 0 };
  }
  return { move: TAIL_MOVE, progress: clamp((local - clipSeconds) / tail) };
}

/** A short line the editor shows under a clip that is shorter than its shot, so the person sees how the rest is filled. */
export function tailWordsOf(move: Move, clipSeconds: number, shotSeconds: number): string | null {
  const tail = clipTailOf(clipSeconds, shotSeconds);
  if (tail === 0) return null;
  const clip = clipSeconds.toFixed(1);
  const rest = tail.toFixed(1);
  if (move === 'hold') return `The clip is ${clip} s. The last ${rest} s of this shot slowly push in on its last frame.`;
  return `The clip is ${clip} s. After it ends, the picture stands still while the camera moves.`;
}
