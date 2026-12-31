import type { Move } from '@/lib/costudio/types';

/** The camera move the player uses. When the system asks for less motion, a shot is a cut: the move is held still. */
export function effectiveMove(move: Move, reducedMotion: boolean): Move {
  return reducedMotion ? 'hold' : move;
}

/** The line that says why a camera move is not shown, or null when it is shown. The player says so rather than hiding it. */
export function motionNote(reducedMotion: boolean, move: Move): string | null {
  return reducedMotion && move !== 'hold' ? 'Camera moves are off because your system asks for less motion.' : null;
}
