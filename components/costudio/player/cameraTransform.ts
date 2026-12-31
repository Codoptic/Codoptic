import type { Move } from '@/lib/costudio/types';
import { effectiveMove } from '../model/motion';

/** A number as CSS wants it: at most two decimals, no trailing zeros. */
const num = (v: number) => String(Number(v.toFixed(2)));

/** The CSS transform of a still at a point in its shot (0 to 1). Small moves: a shot should feel alive, not fly. */
export function cameraTransform(move: Move, progress: number, reducedMotion: boolean): string {
  const m = effectiveMove(move, reducedMotion);
  const p = Math.min(1, Math.max(0, progress));
  switch (m) {
    case 'push_in': return `scale(${num(1 + 0.12 * p)})`;
    case 'pull_out': return `scale(${num(1.12 - 0.12 * p)})`;
    case 'pan_left': return `translate3d(${num(-4 * p)}%, 0, 0)`;
    case 'pan_right': return `translate3d(${num(4 * p)}%, 0, 0)`;
    case 'tilt_up': return `translate3d(0, ${num(-4 * p)}%, 0)`;
    case 'tilt_down': return `translate3d(0, ${num(4 * p)}%, 0)`;
    default: return 'none';
  }
}
