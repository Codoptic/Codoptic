import type { ShotTitle } from '@/lib/costudio/types';

/** Where a title sits in the frame, inside the safe area, as CSS insets. */
export function placeTitle(place: ShotTitle['place'], area: { side: number; top: number; bottom: number }): Record<string, string> {
  const side = `${area.side * 100}%`;
  if (place === 'upper') return { top: `${area.top * 100}%`, left: side, right: side };
  if (place === 'lower') return { bottom: `${(area.bottom + 0.06) * 100}%`, left: side, right: side };
  return { top: '42%', left: side, right: side };
}
