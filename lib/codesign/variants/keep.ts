/**
 * Keep: a finished version replaces the original (the whole design, or the one board the job was for) in ONE change, so one
 * Undo brings the original back. Before it, the present state is saved as a named version. A Keep is refused, with the reason
 * said in words, when the design changed after the versions were made; nothing is changed then.
 */
import type { ChangeRequest, ChangeResult, Design, DesignOp } from '../types';
import type { VersionsJob } from './job';

export interface KeepDeps {
  read(designId: string): Promise<Design | null>;
  applyChange(designId: string, req: ChangeRequest): Promise<ChangeResult>;
  createVersion(designId: string, name: string, by: 'person'): Promise<unknown>;
  /** Copies the picture files of the listed assets from a copy into the design. */
  copyAssets(fromId: string, toId: string, assetIds: string[]): Promise<void>;
  /** Moves a copy to the trash. */
  discard(copyId: string): Promise<unknown>;
}

export type KeepOutcome =
  | { ok: true; revision: number; job: VersionsJob }
  | { ok: false; why: 'changed' | 'missing' | 'not-done' | 'failed'; detail: string };

export const CHANGED_DETAIL = 'The design changed after these versions were made, so Keep is refused and nothing was changed. Make the versions again to compare them with the design as it is now.';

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
    ops.push({ op: 'board.remove', board: job.boardId });
    ops.push({ op: 'board.add', board: kept, index });
  } else {
    for (const board of design.boards) ops.push({ op: 'board.remove', board: board.id });
    copy.boards.forEach((board, index) => ops.push({ op: 'board.add', board, index }));
  }

  // Pictures the version added are written into the design, so its boards can show them.
  const newAssets = Object.keys(copy.assets).filter((id) => !(id in design.assets));
  for (const id of newAssets) ops.push({ op: 'asset.put', id, asset: copy.assets[id]! });
  if (newAssets.length) await deps.copyAssets(version.copyId, job.designId, newAssets);

  await deps.createVersion(job.designId, `Before keeping "${version.name}"`, 'person');
  const result = await deps.applyChange(job.designId, { base: design.revision, by: 'person', ops, label: `Kept "${version.name}"`, requestId });
  if (!result.ok) {
    return { ok: false, why: result.why === 'stale' ? 'changed' : 'failed', detail: result.why === 'stale' ? CHANGED_DETAIL : result.detail };
  }

  job.state = 'kept';
  job.keptN = n;
  // The other versions are no longer needed: they go to the trash, as the kept one is now the design.
  for (const v of job.versions) {
    if (v.copyId) await deps.discard(v.copyId).catch(() => undefined);
    v.copyId = undefined;
  }
  return { ok: true, revision: result.revision, job };
}
