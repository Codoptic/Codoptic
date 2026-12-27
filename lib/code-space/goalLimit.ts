/** How long a goal may work when the person sets no limit. Long enough to count as none, so no page shows it as one. */
export const DEFAULT_GOAL_HOURS = 90 * 24;

export const isLimited = (maxMs: number) => maxMs < DEFAULT_GOAL_HOURS * 3_600_000;
