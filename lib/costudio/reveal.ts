/**
 * Shows one file of a film in Finder. The file is found by its hash inside this film only, so a page never names a path.
 */
import { readAsset } from './store';
import { runOpen, type Runner } from '@/lib/tic/fileOpen';

export type RevealResult = { ok: true } | { ok: false; status: 404 | 422 | 500; error: string };

export async function revealFilm(id: string, hash: string, run: Runner = runOpen, platform: string = process.platform): Promise<RevealResult> {
  if (platform !== 'darwin') return { ok: false, status: 422, error: 'Finder is only on the Mac itself.' };
  const file = await readAsset(id, hash);
  if (!file) return { ok: false, status: 404, error: 'There is no such file in this film.' };
  try {
    await run('/usr/bin/open', ['-R', file.path]);
    return { ok: true };
  } catch {
    return { ok: false, status: 500, error: 'Mac could not show that file.' };
  }
}
