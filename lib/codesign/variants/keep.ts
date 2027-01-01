/**
 * Keep: a finished version replaces the original in ONE change, so one Undo brings the original back. The version carries its
 * tokens, states and components with it. For the whole design they replace the originals. For one screen, a value that differs
 * from the original's gets a new name used only by that screen, so the other screens keep their look. The present state is saved
 * as a named version only once the change is allowed; a Keep refused for a change made meanwhile saves nothing.
 */
import type { ChangeRequest, ChangeResult, Design, DesignOp, Board, Token } from '../types';
import type { VersionsJob } from './job';

export interface KeepDeps {
  read(designId: string): Promise<Design | null>;
  applyChange(designId: string, req: ChangeRequest): Promise<ChangeResult>;
  /** Copies the picture files of the listed assets from a copy into the design. */
  copyAssets(fromId: string, toId: string, assetIds: string[]): Promise<void>;
  /** Removes a version's copy. */
  discard(copyId: string): Promise<unknown>;
}

export type KeepOutcome =
  | { ok: true; revision: number; job: VersionsJob }
  | { ok: false; why: 'changed' | 'missing' | 'not-done' | 'failed'; detail: string };

export const CHANGED_DETAIL = 'The design changed after these versions were made, so Keep is refused and nothing was changed. Make the versions again to compare them with the design as it is now.';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const slug = (s: string) => s.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 24) || 'kept';
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function uniqueName(base: string, taken: Set<string>): string {
  let name = base;
  for (let i = 2; taken.has(name); i += 1) name = `${base}-${i}`;
  taken.add(name);
  return name;
}

/** Points the kept screen's references at the new names, and nothing else. */
function renameRefs(text: string, tokens: Map<string, string>, states: Map<string, string>, components: Map<string, string>): string {
  let out = text;
  for (const [from, to] of tokens) out = out.replace(new RegExp(`var\\(--${escapeRe(from)}\\)`, 'g'), `var(--${to})`);
  for (const [from, to] of states) out = out.split(`"state":${JSON.stringify(from)}`).join(`"state":${JSON.stringify(to)}`);
  for (const [from, to] of components) out = out.split(`"component":{"id":${JSON.stringify(from)}`).join(`"component":{"id":${JSON.stringify(to)}`);
  return out;
}

/** Whole design: the version's tokens, states and components replace the design's. */
function wholeLookOps(design: Design, copy: Design): DesignOp[] {
  const ops: DesignOp[] = [];
  copy.tokens.forEach((t, index) => {
    const cur = design.tokens.find((x) => x.name === t.name);
    if (!cur || !same(cur, t)) ops.push({ op: 'token.put', token: t, index });
  });
  for (const t of design.tokens) if (!copy.tokens.some((x) => x.name === t.name)) ops.push({ op: 'token.remove', name: t.name });
  for (const [name, value] of Object.entries(copy.states)) if (design.states[name] !== value) ops.push({ op: 'state.put', name, value });
  for (const name of Object.keys(design.states)) if (!(name in copy.states)) ops.push({ op: 'state.remove', name });
  copy.components.forEach((c, index) => {
    const cur = design.components.find((x) => x.id === c.id);
    if (!cur || !same(cur, c)) ops.push({ op: 'component.put', component: c, index });
  });
  for (const c of design.components) if (!copy.components.some((x) => x.id === c.id)) ops.push({ op: 'component.remove', id: c.id });
  return ops;
}

/** One screen: values that differ get new names (used only by that screen), returned with the renames to apply to it. */
function screenLookOps(design: Design, copy: Design, versionName: string) {
  const taken = new Set(design.tokens.map((t) => t.name));
  const tokens = new Map<string, string>();
  const states = new Map<string, string>();
  const components = new Map<string, string>();
  const ops: DesignOp[] = [];
  const tag = slug(versionName);
  for (const t of copy.tokens) {
    const cur = design.tokens.find((x) => x.name === t.name);
    if (cur && same(cur, t)) continue;
    if (cur) {
      const name = uniqueName(`${t.name}-${tag}`, taken);
      tokens.set(t.name, name);
      ops.push({ op: 'token.put', token: { ...t, name } satisfies Token });
    } else ops.push({ op: 'token.put', token: t });
  }
  const stateNames = new Set(Object.keys(design.states));
  for (const [name, value] of Object.entries(copy.states)) {
    if (name in design.states && design.states[name] === value) continue;
    if (name in design.states) {
      const next = uniqueName(`${name}-${tag}`, stateNames);
      states.set(name, next);
      ops.push({ op: 'state.put', name: next, value });
    } else ops.push({ op: 'state.put', name, value });
  }
  const componentIds = new Set(design.components.map((c) => c.id));
  for (const c of copy.components) {
    const cur = design.components.find((x) => x.id === c.id);
    if (cur && same(cur, c)) continue;
    if (cur) {
      const id = uniqueName(`${c.id}-${tag}`, componentIds);
      components.set(c.id, id);
      ops.push({ op: 'component.put', component: { ...c, id } });
    } else ops.push({ op: 'component.put', component: c });
  }
  return { ops, tokens, states, components };
}

/**
 * Keep both: a finished version becomes a design of its own, with its own history, and the design is left as it was. The
 * other copies are deleted and the job ends. The copy's title says which version it is.
 */
export async function keepBothVersion(job: VersionsJob, n: number, deps: Pick<KeepDeps, 'read' | 'discard'> & { retitle(copyId: string, title: string): Promise<boolean>; unmark(copyId: string): Promise<void> }): Promise<KeepOutcome> {
  const version = job.versions.find((v) => v.n === n);
  if (!version || version.status !== 'done' || !version.copyId) return { ok: false, why: 'not-done', detail: 'That version is not finished, so it cannot be kept.' };
  const design = await deps.read(job.designId);
  if (!design) return { ok: false, why: 'missing', detail: 'There is no such design.' };
  const copy = await deps.read(version.copyId);
  if (!copy) return { ok: false, why: 'missing', detail: 'That version is no longer there.' };
  await deps.retitle(version.copyId, `${design.title}: ${version.name}`.slice(0, 200));
  await deps.unmark(version.copyId);
  job.state = 'kept';
  job.keptN = n;
  for (const v of job.versions) {
    if (v.copyId && v.copyId !== version.copyId) await deps.discard(v.copyId).catch(() => undefined);
    v.copyId = undefined;
  }
  return { ok: true, revision: copy.revision, job };
}

export async function keepVersion(job: VersionsJob, n: number, deps: KeepDeps, requestId: string): Promise<KeepOutcome> {
  const version = job.versions.find((v) => v.n === n);
  if (!version || version.status !== 'done' || !version.copyId) return { ok: false, why: 'not-done', detail: 'That version is not finished, so it cannot be kept.' };
  const design = await deps.read(job.designId);
  if (!design) return { ok: false, why: 'missing', detail: 'There is no such design.' };
  if (design.revision !== job.baseRevision) return { ok: false, why: 'changed', detail: CHANGED_DETAIL };
  const copy = await deps.read(version.copyId);
  if (!copy) return { ok: false, why: 'missing', detail: 'That version is no longer there.' };

  const ops: DesignOp[] = [];
  if (job.boardId) {
    const index = design.boards.findIndex((b) => b.id === job.boardId);
    const kept = copy.boards.find((b) => b.id === job.boardId);
    if (index < 0 || !kept) return { ok: false, why: 'missing', detail: 'That board is not in the design any more.' };
    const look = screenLookOps(design, copy, version.name);
    ops.push(...look.ops);
    const board = JSON.parse(renameRefs(JSON.stringify(kept), look.tokens, look.states, look.components)) as Board;
    ops.push({ op: 'board.remove', board: job.boardId });
    ops.push({ op: 'board.add', board, index });
  } else {
    // The design's screens go first: a token the version removed is still in use on them until they are gone.
    for (const board of design.boards) ops.push({ op: 'board.remove', board: board.id });
    ops.push(...wholeLookOps(design, copy));
    copy.boards.forEach((board, index) => ops.push({ op: 'board.add', board, index }));
  }

  // Pictures the version added are written into the design, so its boards can show them.
  const newAssets = Object.keys(copy.assets).filter((id) => !(id in design.assets));
  for (const id of newAssets) ops.push({ op: 'asset.put', id, asset: copy.assets[id]! });

  // The present state is saved as a named version inside the change itself (versionBefore), so it is named only when the change
  // goes in: a Keep refused for a change made meanwhile leaves no version behind.
  if (newAssets.length) await deps.copyAssets(version.copyId, job.designId, newAssets);
  const result = await deps.applyChange(job.designId, { base: job.baseRevision, by: 'person', ops, label: `Kept "${version.name}"`, requestId, versionBefore: `Before keeping "${version.name}"` });
  if (!result.ok) {
    return { ok: false, why: result.why === 'stale' ? 'changed' : 'failed', detail: result.why === 'stale' ? CHANGED_DETAIL : result.detail };
  }

  job.state = 'kept';
  job.keptN = n;
  for (const v of job.versions) {
    if (v.copyId) await deps.discard(v.copyId).catch(() => undefined);
    v.copyId = undefined;
  }
  return { ok: true, revision: result.revision, job };
}
