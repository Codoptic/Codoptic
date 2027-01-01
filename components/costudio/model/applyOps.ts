import { apply } from '@/lib/costudio/ops';
import { LIMITS, type Op, type Project, type Shot, type ShotFields } from '@/lib/costudio/types';

export type ApplyResult = { ok: true; project: Project } | { ok: false; detail: string };

/** A new shot takes the length and cut the person sees in a blank film. The server keeps the same defaults. */
const BLANK_SHOT: Omit<Shot, 'id'> = {
  name: 'New shot', scene: '', picture: '', action: '', references: [], line: '', title: null,
  seconds: 5, move: 'hold', cut: 'cut', takes: [], still: null, clip: null,
};

/**
 * Applies a list of changes to a copy of the film, as the screen shows them at once. The server runs the same rules, so
 * the two agree. Nothing is changed when one step does not fit: the answer says which step, in plain words.
 */
export function applyOps(project: Project, ops: Op[], makeId: () => string): ApplyResult {
  let next: Project = { ...project, shots: [...project.shots], references: [...project.references] };
  for (const op of ops) {
    const step = applyOne(next, op, makeId);
    if (!step.ok) return step;
    next = step.project;
  }
  return { ok: true, project: next };
}

function findShot(project: Project, id: string): number {
  return project.shots.findIndex((s) => s.id === id);
}

/** The rules for split, trim, start picture and undo live in one place: the server's apply. The screen asks it the same way. */
function viaRules(project: Project, op: Op, makeId: () => string): ApplyResult {
  const result = apply(project, [op], { internal: true, newId: makeId });
  return result.ok ? { ok: true, project: result.project } : { ok: false, detail: result.error };
}

function applyOne(project: Project, op: Op, makeId: () => string): ApplyResult {
  switch (op.op) {
    case 'split_shot':
    case 'trim_shot':
    case 'set_poster':
    case 'put_shot':
    case 'put_poster':
      return viaRules(project, op, makeId);
    case 'set':
      return viaRules(project, op, makeId);
    case 'add_shot': {
      if (project.shots.length >= LIMITS.shots) return { ok: false, detail: `A film has at most ${LIMITS.shots} shots.` };
      const shot: Shot = { ...BLANK_SHOT, ...stripUndefined(op.shot), id: op.shot.id ?? makeId() } as Shot;
      const at = op.at === undefined ? project.shots.length : clamp(op.at, 0, project.shots.length);
      const shots = [...project.shots];
      shots.splice(at, 0, shot);
      return { ok: true, project: { ...project, shots } };
    }
    case 'set_shot': {
      const i = findShot(project, op.id);
      if (i < 0) return unknownShot(op.id);
      const shots = [...project.shots];
      shots[i] = { ...shots[i]!, ...stripUndefined(op.fields) } as Shot;
      return { ok: true, project: { ...project, shots } };
    }
    case 'move_shot': {
      const i = findShot(project, op.id);
      if (i < 0) return unknownShot(op.id);
      const shots = [...project.shots];
      const [moved] = shots.splice(i, 1);
      // The place counts from one, as the server's does: the copy on the screen must match the film it is saved as.
      shots.splice(clamp(op.to - 1, 0, shots.length), 0, moved!);
      return { ok: true, project: { ...project, shots } };
    }
    case 'remove_shot': {
      const i = findShot(project, op.id);
      if (i < 0) return unknownShot(op.id);
      return { ok: true, project: { ...project, shots: project.shots.filter((_, k) => k !== i) } };
    }
    case 'duplicate_shot': {
      const i = findShot(project, op.id);
      if (i < 0) return unknownShot(op.id);
      if (project.shots.length >= LIMITS.shots) return { ok: false, detail: `A film has at most ${LIMITS.shots} shots.` };
      const copy: Shot = { ...project.shots[i]!, id: makeId(), name: `${project.shots[i]!.name} copy` };
      const shots = [...project.shots];
      shots.splice(i + 1, 0, copy);
      return { ok: true, project: { ...project, shots } };
    }
    case 'add_take': {
      const i = findShot(project, op.shot);
      if (i < 0) return unknownShot(op.shot);
      const shot = project.shots[i]!;
      const takes = [...shot.takes, op.take];
      const chosen = op.use ? (op.take.kind === 'clip' ? { clip: op.take.id } : { still: op.take.id }) : {};
      return replaceShot(project, i, { ...shot, takes, ...chosen });
    }
    case 'use_take': {
      const i = findShot(project, op.shot);
      if (i < 0) return unknownShot(op.shot);
      const shot = project.shots[i]!;
      return replaceShot(project, i, op.kind === 'clip' ? { ...shot, clip: op.take } : { ...shot, still: op.take });
    }
    case 'remove_take': {
      const i = findShot(project, op.shot);
      if (i < 0) return unknownShot(op.shot);
      const shot = project.shots[i]!;
      return replaceShot(project, i, { ...shot, takes: shot.takes.filter((take) => take.id !== op.take) });
    }
    case 'set_reference': {
      const at = project.references.findIndex((r) => r.id === op.reference.id);
      const references = [...project.references];
      if (at < 0) references.push(op.reference);
      else references[at] = op.reference;
      return { ok: true, project: { ...project, references } };
    }
    case 'remove_reference':
      return { ok: true, project: { ...project, references: project.references.filter((r) => r.id !== op.id) } };
  }
}

function replaceShot(project: Project, i: number, shot: Shot): ApplyResult {
  const shots = [...project.shots];
  shots[i] = shot;
  return { ok: true, project: { ...project, shots } };
}

function unknownShot(id: string): ApplyResult {
  return { ok: false, detail: `There is no shot with the id ${id}. It may have been removed.` };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function stripUndefined<T extends object>(fields: Partial<T> | ShotFields): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<T>;
}
