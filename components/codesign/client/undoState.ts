/** Whether a design has a step to take back, from its history: each change adds a step and each take-back removes one. */
export function canTakeBack(entries: Array<{ undoes?: number }>): boolean {
  let steps = 0;
  for (const entry of entries) steps += entry.undoes === undefined ? 1 : -1;
  return steps > 0;
}

/** Whether a design has a take-back to put back: the last step in its history is a take-back, with no change since. */
export function canPutBack(entries: Array<{ undoes?: number; redoes?: number }>): boolean {
  const last = entries[entries.length - 1];
  return last !== undefined && last.undoes !== undefined;
}
