/** Each shot's share of the bar, in per cent, in proportion to its length. Equal shares when the film has no length yet. */
export function blockShares(seconds: number[]): number[] {
  if (seconds.length === 0) return [];
  const total = seconds.reduce((a, b) => a + b, 0);
  if (total <= 0) return seconds.map(() => 100 / seconds.length);
  return seconds.map((s) => (s / total) * 100);
}
