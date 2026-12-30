/**
 * Staging and sending a hand-off. Staging writes into the design's own folder in the store. Sending copies a staged package
 * into a project folder the person names, under codesign-handoff/<design>/<stamp>. Nothing here starts a coding run.
 */
import { lstat, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DESIGN_ID, designsRoot } from '../store';
import type { Design } from '../types';
import { buildPack, type PackFile } from './pack';

const STAMP_RE = /^\d{8}T\d{6}Z$/;

export interface Staged {
  stamp: string;
  files: string[];
  brief: string;
}

function stagedDir(designId: string, stamp: string): string {
  return path.join(designsRoot(), designId, 'handoff', stamp);
}

export async function stagePack(designId: string, boardIds: string[] | undefined, working?: Design): Promise<Staged | { error: string }> {
  if (!DESIGN_ID.test(designId)) return { error: 'There is no such design.' };
  const pack = await buildPack(designId, boardIds, working);
  if ('error' in pack) return pack;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const root = stagedDir(designId, stamp);
  for (const file of pack.files) await writeInside(root, file);
  return { stamp, files: pack.files.map((f) => f.path), brief: pack.brief };
}

async function writeInside(root: string, file: PackFile): Promise<void> {
  const target = path.resolve(root, file.path);
  if (!target.startsWith(path.resolve(root) + path.sep)) throw new Error('A package file would leave its folder.');
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, file.bytes);
}

/** Copies a staged package into `<projectDir>/codesign-handoff/<designId>/<stamp>`. The project folder must already exist. */
export async function sendPack(designId: string, stamp: string, projectDir: string): Promise<{ target: string; files: number } | { error: string }> {
  if (!DESIGN_ID.test(designId)) return { error: 'There is no such design.' };
  if (!STAMP_RE.test(stamp)) return { error: 'That hand-off is not one this design made.' };
  if (!path.isAbsolute(projectDir) || projectDir.split(/[\\/]/).includes('..')) return { error: 'The project folder must be an absolute path with no "..".' };
  const project = await stat(projectDir).catch(() => null);
  if (!project?.isDirectory()) return { error: 'The project folder does not exist.' };
  const source = stagedDir(designId, stamp);
  const sourceStat = await stat(source).catch(() => null);
  if (!sourceStat?.isDirectory()) return { error: 'That hand-off is not staged any more. Make it again.' };

  const parts = ['codesign-handoff', designId, stamp];
  const target = path.join(projectDir, ...parts);
  // Every folder the package will create or write into must be a real folder, not a link: mkdir would follow one.
  const linked = await linkAlong(projectDir, parts);
  if (linked) return { error: `${linked} is a link in the project, so nothing was written.` };
  await mkdir(target, { recursive: true });
  let count = 0;
  for (const rel of await listFiles(source, '')) {
    const from = path.join(source, rel);
    const to = path.join(target, rel);
    if (!to.startsWith(target + path.sep)) return { error: 'A package file would leave the hand-off folder.' };
    const relParts = rel.split('/');
    const inner = await linkAlong(target, relParts.slice(0, -1));
    if (inner) return { error: `${inner} is a link in the project, so it was not written.` };
    await mkdir(path.dirname(to), { recursive: true });
    const existing = await lstat(to).catch(() => null);
    if (existing?.isSymbolicLink()) return { error: `${rel} is a link in the project, so it was not written.` };
    await writeFile(to, await readFile(from));
    count += 1;
  }
  return { target, files: count };
}

/** The first folder or file on the way down from `base` that is a link, or null. `base` itself is the person's and is not checked. */
async function linkAlong(base: string, parts: string[]): Promise<string | null> {
  let current = base;
  for (const part of parts) {
    current = path.join(current, part);
    const st = await lstat(current).catch(() => null);
    if (st?.isSymbolicLink()) return part;
  }
  return null;
}

async function listFiles(root: string, rel: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(path.join(root, rel), { withFileTypes: true })) {
    const next = path.posix.join(rel, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(root, next)));
    else if (entry.isFile()) out.push(next);
  }
  return out;
}
