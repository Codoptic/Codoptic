/**
 * Plans a tidy-up for one folder on disk: refuses folders Tic must not touch, scans the top level, hashes only files that share
 * a size (so 5,000 files do not all get read), and builds the plan. Writes nothing; saving the plan is the caller's step.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { newPlanId } from './journal';
import { buildPlan, type Plan, type Scanned } from './plan';
import { guardFolder, scanFolder } from './scan';

export interface PlanFolderOptions {
  now?: number;
  /** The home folder, which is refused as a whole. Defaults to the person's home folder. */
  home?: string;
  /** Whether to look for exact duplicates by content. Off, only sizes are compared, so no duplicates are found. */
  hash?: boolean;
  leaveOut?: string[];
}

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve());
  });
  return hash.digest('hex');
}

/** Content hashes for the files whose size matches another file's: only these can be duplicates. */
async function hashSameSize(files: Scanned[]): Promise<Map<string, string>> {
  const bySize = new Map<number, Scanned[]>();
  for (const file of files) bySize.set(file.size, [...(bySize.get(file.size) ?? []), file]);
  const digests = new Map<string, string>();
  for (const same of bySize.values()) {
    if (same.length < 2) continue;
    for (const file of same) digests.set(file.path, await sha256(file.path));
  }
  return digests;
}

/** The plan for one folder. Throws, with the reason in plain words, when the folder must not be tidied. */
export async function planFolder(root: string, options: PlanFolderOptions = {}): Promise<{ plan: Plan }> {
  const now = options.now ?? Date.now();
  const refusal = await guardFolder(root, options.home);
  if (refusal) throw new Error(refusal);
  const { files, skipped } = await scanFolder(root);
  const digests = options.hash ? await hashSameSize(files) : new Map<string, string>();
  const plan = buildPlan({
    root: path.resolve(root),
    files,
    skipped,
    now,
    id: newPlanId(),
    leaveOut: options.leaveOut,
    taken: (relative) => existsSync(path.join(root, relative)),
    hash: (file) => digests.get(file.path),
  });
  return { plan };
}
