import type { Take } from '@/lib/costudio/types';

/** Where a picture came from, in the person's words. The model's id stays out of the button text (it is in the tooltip). */
export function takeOrigin(by: string): string {
  if (by === 'upload') return 'uploaded';
  if (by.startsWith('local:')) return 'made on this Mac';
  return 'made for this film';
}

/** The accessible name of a take: when it was made, and where it came from. A clip says so. */
export function takeLabel(take: Pick<Take, 'at' | 'by'> & { kind?: Take['kind'] }): string {
  const time = new Date(take.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `${take.kind === 'clip' ? 'Clip' : 'Take'} ${takeOrigin(take.by)} at ${time}`;
}
