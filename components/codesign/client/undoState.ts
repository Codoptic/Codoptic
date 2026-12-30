/** Whether a design has a step to take back, from its history: each change adds a step and each take-back removes one. */
export function canTakeBack(entries: Array<{ undoes?: number }>): boolean {
  let steps = 0;
  for (const entry of entries) steps += entry.undoes === undefined ? 1 : -1;
  return steps > 0;
}
