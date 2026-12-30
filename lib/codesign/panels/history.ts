/**
 * The History panel's rules: the steps a person sees, who made each one, and the design as it was at an earlier revision.
 * Pure. An earlier state is worked out by taking back the changes after it, on a copy, so nothing is changed by looking.
 */
import { diffDesigns } from '@/lib/codesign/diff';
import { applyOps } from '@/lib/codesign/ops';
import type { Author, Design, DesignOp, HistoryEntry } from '@/lib/codesign/types';

export interface HistoryStep {
  /** The newest revision in the step: a stable key for lists and for looking at it. */
  id: number;
  revisions: number[];
  by: Author;
  who: string;
  label: string;
  /** How many changes the step holds (one drag can be many). */
  count: number;
  at: number;
  /** True when a later change took this step back. */
  undone: boolean;
}

export function whoOf(by: Author): string {
  return by === 'agent' ? 'Codesign' : 'You';
}

/**
 * Changes as steps, newest first. Consecutive changes by one author with the same merge key are one step (one drag). A
 * take-back or put-back is a step of its own, and marks the step it changed.
 */
export function groupHistory(entries: HistoryEntry[]): HistoryStep[] {
  const byRev = new Map(entries.map((e) => [e.revision, e]));
  const steps: Array<HistoryStep & { key?: string }> = [];
  const stepOf = new Map<number, (typeof steps)[number]>();
  for (const e of entries) {
    if (e.undoes !== undefined || e.redoes !== undefined) {
      const target = byRev.get((e.undoes ?? e.redoes)!);
      const step = { id: e.revision, revisions: [e.revision], by: e.by, who: whoOf(e.by), label: `${e.undoes !== undefined ? 'Took back' : 'Put back'}: ${target?.label ?? 'a change'}`, count: 1, at: e.at, undone: false };
      steps.push(step);
      const hit = stepOf.get((e.undoes ?? e.redoes)!);
      if (hit) hit.undone = e.undoes !== undefined;
      continue;
    }
    const top = steps[steps.length - 1];
    if (top && e.merge && top.key === e.merge && top.by === e.by && !top.undone && top.revisions[top.revisions.length - 1] === e.revision - 1) {
      top.revisions.push(e.revision);
      top.count += 1;
      top.at = e.at;
      top.id = e.revision;
      stepOf.set(e.revision, top);
      continue;
    }
    const step = { id: e.revision, revisions: [e.revision], by: e.by, who: whoOf(e.by), label: e.label || 'Changed the design', count: 1, at: e.at, undone: false, key: e.merge };
    steps.push(step);
    stepOf.set(e.revision, step);
  }
  return steps.map(({ key: _key, ...rest }) => rest).reverse();
}

/**
 * The design as it was at `revision`: every change after it is taken back, newest first, on a copy. The design passed in is
 * not changed.
 */
export function designBefore(design: Design, entries: HistoryEntry[], revision: number): { ok: true; design: Design } | { ok: false; detail: string } {
  const newer = entries.filter((e) => e.revision > revision).sort((a, b) => b.revision - a.revision);
  let current: Design = design;
  for (const e of newer) {
    const step = applyOps(current, e.undo, { undo: true });
    if (!step.ok) return { ok: false, detail: step.detail };
    current = step.design;
  }
  return { ok: true, design: { ...current, revision } };
}

/**
 * The operations that take the design back to `revision` as one change, so going back is a new step in History. They are
 * the same operations a version restore uses (a difference between two designs), so the change goes through the normal
 * checks. A change made later to a locked element is not replayed in the wrong order, which is why this is not a replay of
 * the undo lists.
 */
export function goBackOps(design: Design, entries: HistoryEntry[], revision: number): { ok: true; ops: DesignOp[] } | { ok: false; detail: string } {
  const past = designBefore(design, entries, revision);
  if (!past.ok) return past;
  const ops = diffDesigns(design, past.design);
  if (!ops.length) return { ok: false, detail: 'The design is already at that point.' };
  const check = applyOps(design, ops);
  if (!check.ok) return { ok: false, detail: check.detail };
  return { ok: true, ops };
}
