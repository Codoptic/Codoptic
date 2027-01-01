import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { duplicateDesign } from '../../store';
import type { Design } from '../../types';
import { VERSION_MARKER } from '../job';
import { isRunning } from '../run';

/** A copy made the way the route makes one: it carries the version marker, so deleting it later is allowed. */
export async function duplicateAsVersion(designId: string): Promise<Design> {
  const copy = await duplicateDesign(designId);
  await writeFile(path.join(process.env.CODOPTIC_STATE_DIR!, 'designs', copy.id, VERSION_MARKER), JSON.stringify({ of: designId, at: Date.now() }));
  return copy;
}

/** Waits until no run is in progress for this design. */
export async function waitIdle(designId: string): Promise<void> {
  for (let i = 0; i < 2000 && isRunning(designId); i += 1) await new Promise((r) => setTimeout(r, 5));
  if (isRunning(designId)) throw new Error('a run did not stop');
}
