/**
 * The clip program's limits: its frame rate, the frames it drops, the most frames it makes, and how many frames a shot asks for.
 * Pure and free of node modules, so the editor can show the same limits as the job (parts.ts, request.ts).
 */
export const CLIP_FPS = 24;
export const DROP_FRAMES = 4;
export const MAX_FRAMES = 121;

/** The shot's length plus the dropped frames, as 4n+1 frames (the program's rule), at most 121. */
export function framesFor(seconds: number): number {
  const wanted = Math.round(seconds * CLIP_FPS) + DROP_FRAMES;
  const n = Math.max(2, Math.ceil((wanted - 1) / 4));
  return Math.min(MAX_FRAMES, 4 * n + 1);
}
