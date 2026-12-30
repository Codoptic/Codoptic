/** Where an item goes when it is dropped or moved to `to`, kept inside the list. */
export function moveIndex(from: number, to: number, length: number): number {
  void from;
  return Math.min(Math.max(to, 0), Math.max(length - 1, 0));
}

/** The place one Alt+Arrow step takes a shot to, or null when that would leave the list. */
export function keyboardMove(index: number, key: string, length: number): number | null {
  if (key === 'ArrowLeft' && index > 0) return index - 1;
  if (key === 'ArrowRight' && index < length - 1) return index + 1;
  return null;
}
