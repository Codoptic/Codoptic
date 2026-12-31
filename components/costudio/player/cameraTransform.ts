import type { Move } from '@/lib/costudio/types';
import { cameraStyle } from '@/lib/costudio/camera';
import { effectiveMove } from '../model/motion';

/** The CSS transform of a still at a point in its shot (0 to 1), the same move the exported film makes (lib/costudio/camera.ts). */
export function cameraTransform(move: Move, progress: number, reducedMotion: boolean): string {
  return cameraStyleFor(move, progress, reducedMotion).transform;
}

/** The transform and the point it grows from. When the system asks for less motion, the still is held. */
export function cameraStyleFor(move: Move, progress: number, reducedMotion: boolean) {
  return cameraStyle(effectiveMove(move, reducedMotion), progress);
}
