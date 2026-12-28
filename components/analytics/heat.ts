/**
 * The colour scale for the calendar view. Quartiles of the days with use, not a linear scale of the busiest day: one huge day
 * no longer makes every other day look empty. Every day with any use lands in one of four levels, so a small day is still visible.
 */

export type HeatLevel = 0 | 1 | 2 | 3 | 4;

/** Three cut points: the lower bounds of levels 2, 3 and 4, taken from the quartiles of the days with use. */
export function heatCuts(values: readonly number[]): [number, number, number] {
  const active = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (active.length === 0) return [0, 0, 0];
  const at = (fraction: number) => active[Math.min(active.length - 1, Math.floor(active.length * fraction))]!;
  return [at(0.25), at(0.5), at(0.75)];
}

/** 0 for a day with no use, else 1 to 4 by which quartile the day falls in. */
export function heatLevel(tokens: number, cuts: readonly number[]): HeatLevel {
  if (tokens <= 0) return 0;
  return (1 + cuts.filter((cut) => tokens >= cut).length) as HeatLevel;
}
