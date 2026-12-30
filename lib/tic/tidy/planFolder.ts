/**
 * Plans a tidy-up for one folder on disk: refuses folders Tic must not touch, scans the top level, hashes only files that share
 * a size (so 5,000 files do not all get read), and builds the plan. Writes nothing; saving the plan is the caller's step.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import os from 'node:os';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { newPlanId } from './journal';
import { buildPlan, type FolderItem, type Plan, type Scanned, type Skipped } from './plan';
import { guardFolder, scanFolder } from './scan';
import { folderVerdict, nestedFiles, walkSubtree } from './folders';

export interface PlanFolderOptions {
  now?: number;
  /** The person named a folder that holds project files again, after being told. */
  confirmProject?: boolean;
  /** The home folder, which is refused as a whole. Defaults to the person's home folder. */
  home?: string;
  /** Whether to look for exact duplicates by content. Off, only sizes are compared, so no duplicates are found. */
  hash?: boolean;
  leaveOut?: string[];
  /** How many folders deep to reorganise the files inside subfolders that stay put. 0 leaves them alone. */
  depth?: number;
  /** Names already there that are not planned at all (for "keep it tidy", what was there before the yes). */
  ignore?: string[];
  /** Plan files only: loose subfolders are not moved. */
  onlyFiles?: boolean;
  /** Duplicates go to a folder inside the one tidied (default), or to the Trash in `trashDir`. */
  duplicatesTo?: 'folder' | 'trash';
  trashDir?: string;
}

/** Small files are read whole, which is quick; large ones are streamed so memory stays flat. */
const WHOLE_READ_MAX = 8 * 1024 * 1024;
const HASH_BATCH = 32;

async function sha256(file: string, size: number): Promise<string> {
  const hash = createHash('sha256');
  if (size <= WHOLE_READ_MAX) {
    hash.update(await readFile(file));
    return hash.digest('hex');
  }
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
  const candidates = [...bySize.values()].filter((same) => same.length > 1).flat();
  const digests = new Map<string, string>();
  for (let start = 0; start < candidates.length; start += HASH_BATCH) {
    const batch = candidates.slice(start, start + HASH_BATCH);
    const results = await Promise.all(batch.map(async (file) => [file.path, await sha256(file.path, file.size)] as const));
    for (const [file, digest] of results) digests.set(file, digest);
  }
  return digests;
}

/** The plan for one folder. Throws, with the reason in plain words, when the folder must not be tidied. */
export async function planFolder(root: string, options: PlanFolderOptions = {}): Promise<{ plan: Plan }> {
  const now = options.now ?? Date.now();
  const refusal = await guardFolder(root, options.home, { projectConfirmed: options.confirmProject === true });
  if (refusal) throw new Error(refusal);
  const scanned = await scanFolder(root);
  const ignored = new Set(options.ignore ?? []);
  const skipped: Skipped[] = [...scanned.skipped].filter((item) => !ignored.has(item.name));
  const folders: FolderItem[] = [];
  const nested: Scanned[] = [];
  for (const dir of options.onlyFiles ? [] : scanned.folders.filter((item) => !ignored.has(item.name))) {
    const sub = await walkSubtree(dir.path);
    const verdict = folderVerdict(sub, now);
    const base = { name: dir.name, path: dir.path, size: sub.bytes, digest: sub.digest };
    if ('group' in verdict) {
      folders.push({ ...base, group: verdict.group });
      continue;
    }
    folders.push({ ...base, why: verdict.why });
    if ((options.depth ?? 0) > 0) nested.push(...(await nestedFiles(dir.path, dir.name, options.depth ?? 0, skipped)));
  }
  const files = [...scanned.files.filter((item) => !ignored.has(item.name)), ...nested];
  const digests = options.hash ? await hashSameSize(files) : new Map<string, string>();
  const plan = buildPlan({
    root: path.resolve(root),
    files,
    skipped,
    folders,
    now,
    id: newPlanId(),
    leaveOut: options.leaveOut,
    duplicatesTo: options.duplicatesTo,
    trashDir: options.trashDir ?? path.join(options.home ?? os.homedir(), '.Trash'),
    taken: (relative) => existsSync(path.join(root, relative)),
    hash: (file) => digests.get(file.path),
  });
  return { plan };
}
