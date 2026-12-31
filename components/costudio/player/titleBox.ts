import { placeY, safeArea } from '@/lib/costudio/overlayRules';
import type { Format, ShotTitle } from '@/lib/costudio/types';

/**
 * Where a title's centre sits in the frame, as CSS: the same height and safe-area margins the exported film uses (overlayRules.ts).
 * The title is centred on that height with translateY(-50%), as the film centres its plate.
 */
export function placeTitle(place: ShotTitle['place'], format: Format): { top: string; left: string; right: string; transform: string } {
  const a = safeArea(format);
  return {
    top: `${(placeY(place, format) * 100).toFixed(2)}%`,
    left: `${(a.left * 100).toFixed(2)}%`,
    right: `${(a.right * 100).toFixed(2)}%`,
    transform: 'translateY(-50%)',
  };
}
