import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { isCodeSpaceHiddenPath } from '@/lib/code-space/core';
import { replaceFileText, saveEditorFile, sha256Text, textOf } from '@/lib/code-space/fileEditor';
import { buildMentionIndex } from '@/lib/code-space/mentions/index';
import { queryMentionSuggestions } from '@/lib/code-space/mentions/query';
import { forgetProjectFileList, projectFileList } from '@/lib/code-space/mentions/projectIndex';
import { realPathWithin, resolveCodeSpaceChild } from '@/lib/code-space/runtime/filePaths';
import { invalidateRepositoryFileCache, isSecretFilePath, listAllProjectFiles } from '@/lib/code-space/runtime/repoMap';
import { isProtectedWriteTarget } from '@/lib/security/pathGuard';
import { contentTypeOf } from './contentTypes';
import { fingerprintOf, forgetUndo, moveItem, readUndo, recordUndo, setAside, undoDir } from './fileUndo';

/** The phone's view of a project's files. Every path is relative to the project root and is checked here, not by the caller. */

/** Text the phone opens or saves. Larger text is refused, and the message says so. */
export const TEXT_MAX_BYTES = 1_500_000;
/** Pictures shown on the phone, sent as base64. */
export const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
const FIND_LIMIT = 50;
const TEXT_SEARCH_FILES = 5_000;

const rel = z.string().max(1_000);
const requestId = z.string().min(8).max(64);
const text = z.string().max(TEXT_MAX_BYTES);

/** What the files POST may do. One name per action; a request with any other field is refused. */
export const FileChange = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('write'), requestId, path: rel.min(1), content: text, hash: z.string().min(1).max(200) }),
  z.strictObject({ do: z.literal('create'), requestId, path: rel.min(1), content: text.optional() }),
  z.strictObject({ do: z.literal('mkdir'), requestId, path: rel.min(1) }),
  z.strictObject({ do: z.literal('rename'), requestId, path: rel.min(1), nextPath: rel.min(1) }),
  z.strictObject({ do: z.literal('move'), requestId, path: rel.min(1), nextPath: rel.min(1) }),
  z.strictObject({ do: z.literal('duplicate'), requestId, path: rel.min(1), nextPath: rel.min(1) }),
  z.strictObject({ do: z.literal('delete'), requestId, path: rel.min(1) }),
  z.strictObject({ do: z.literal('undo'), requestId, undoId: z.string().min(1).max(64) }),
]);
export type FileChange = z.infer<typeof FileChange>;

/** A refusal carries a status and one sentence a person can act on. A change that worked carries `undoId` when it can be undone. */
export type Outcome =
  | { ok: true; said: string; undoId?: string; hash?: string }
  | { ok: false; code: string; said: string; status: number; currentHash?: string | null };

type Refusal = { ok: false; status: number; said: string };
const refuse = (status: number, said: string): Refusal => ({ ok: false, status, said });
const fail = (status: number, code: string, said: string): Outcome => ({ ok: false, code, said, status });
const base = (p: string) => path.posix.basename(p);

async function exists(absolute: string): Promise<boolean> {
  return fs.lstat(absolute).then(() => true, () => false);
}
async function sameItem(a: string, b: string): Promise<boolean> {
  if (a.toLowerCase() !== b.toLowerCase()) return false;
  const [one, two] = await Promise.all([fs.lstat(a), fs.lstat(b)]);
  return one.ino === two.ino && one.dev === two.dev;
}
async function isFolder(absolute: string): Promise<boolean> {
  return fs.stat(absolute).then((info) => info.isDirectory(), () => false);
}

/** A path the project names, checked lexically and then through links. Secret and version-control paths are refused. */
async function locate(root: string, relative: string, allowRoot = false): Promise<{ ok: true; root: string; abs: string; rel: string } | Refusal> {
  const resolved = resolveCodeSpaceChild(root, relative, { allowRoot });
  if (!resolved.ok) return refuse(400, resolved.error);
  if (isProtectedWriteTarget(resolved.rel) || isSecretFilePath(resolved.rel)) return refuse(403, `${base(resolved.rel)} is a secret or version-control file, so the phone does not open or change it.`);
  const real = await realPathWithin(resolved.root, resolved.child);
  if (real === null) return refuse(400, 'That path leads outside the project through a link, so it is refused.');
  if (isProtectedWriteTarget(real) || isSecretFilePath(real)) return refuse(403, 'That link leads to a secret or version-control file, so the phone does not open or change it.');
  return { ok: true, root: resolved.root, abs: resolved.child, rel: resolved.rel };
}

const invalidate = (root: string) => {
  invalidateRepositoryFileCache(root);
  forgetProjectFileList(root);
};

export interface FolderEntry { name: string; path: string; type: 'dir' | 'file'; size: number; modifiedAt: number }

/** The files and folders in one folder. Secret files are left out and counted; build folders and .git are not listed at all. */
export async function listFolder(root: string, relative: string): Promise<{ ok: true; path: string; entries: FolderEntry[]; leftOut: number } | Refusal> {
  const folder = await locate(root, relative, true);
  if (!folder.ok) return folder;
  let dirents;
  try {
    dirents = await fs.readdir(folder.abs, { withFileTypes: true });
  } catch {
    return refuse(404, 'That folder is not there.');
  }
  const entries: FolderEntry[] = [];
  let leftOut = 0;
  for (const dirent of dirents) {
    if (isCodeSpaceHiddenPath(dirent.name, dirent.isDirectory())) continue;
    const childRel = folder.rel ? `${folder.rel}/${dirent.name}` : dirent.name;
    const childAbs = path.join(folder.abs, dirent.name);
    if (isSecretFilePath(childRel)) {
      leftOut += 1;
      continue;
    }
    const real = await realPathWithin(folder.root, childAbs);
    if (real === null || isProtectedWriteTarget(real)) continue;
    if (isSecretFilePath(real)) {
      leftOut += 1;
      continue;
    }
    const info = await fs.stat(childAbs).catch(() => null);
    if (!info || !(info.isDirectory() || info.isFile())) continue;
    entries.push({ name: dirent.name, path: childRel, type: info.isDirectory() ? 'dir' : 'file', size: info.isDirectory() ? 0 : info.size, modifiedAt: info.mtimeMs });
  }
  entries.sort((a, b) => (a.type !== b.type ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name)));
  return { ok: true, path: folder.rel, entries, leftOut };
}

export type FileView =
  | { kind: 'text'; path: string; content: string; hash: string; size: number; modifiedAt: number }
  | { kind: 'image'; path: string; contentType: string; size: number; data: string }
  | { kind: 'binary'; path: string; contentType: string; size: number };

/** One file for the phone to show or edit. Text over 1.5 MB and pictures over 3 MB are refused, with the reason. */
export async function readProjectFile(root: string, relative: string): Promise<({ ok: true } & FileView) | Refusal> {
  const file = await locate(root, relative);
  if (!file.ok) return file;
  const info = await fs.stat(file.abs).catch(() => null);
  if (!info?.isFile()) return refuse(404, 'That is not a file.');
  const kind = contentTypeOf(file.rel);
  if (kind.viewable === 'image') {
    if (info.size > IMAGE_MAX_BYTES) return refuse(413, 'That picture is larger than 3 MB, so it cannot be shown on the phone. Open it on your Mac.');
    return { ok: true, kind: 'image', path: file.rel, contentType: kind.type.split(';')[0]!, size: info.size, data: (await fs.readFile(file.abs)).toString('base64') };
  }
  if (kind.viewable === 'pdf') return { ok: true, kind: 'binary', path: file.rel, contentType: kind.type, size: info.size };
  if (info.size > TEXT_MAX_BYTES) return refuse(413, 'That file is larger than 1.5 MB, so it cannot be edited on the phone. Open it on your Mac.');
  const buffer = await fs.readFile(file.abs);
  const content = buffer.includes(0) ? null : textOf(buffer);
  if (content === null) return { ok: true, kind: 'binary', path: file.rel, contentType: kind.type, size: info.size };
  return { ok: true, kind: 'text', path: file.rel, content, hash: sha256Text(content), size: info.size, modifiedAt: info.mtimeMs };
}

/** Files whose names match, best first, from the same index and ranking as the @ mention picker. Secret files are never offered. */
export async function findNames(root: string, query: string): Promise<{ files: Array<{ path: string }>; more: boolean }> {
  const list = await projectFileList(root);
  const index = buildMentionIndex(list.files.map((file) => ({ path: file.path, size: file.size, mtime: file.mtime })));
  const ranked = queryMentionSuggestions(index, { rawToken: query, maxResults: 100 });
  const files = ranked.filter((item) => item.type === 'file' && !isSecretFilePath(item.relativePath)).map((item) => ({ path: item.relativePath }));
  return { files: files.slice(0, FIND_LIMIT), more: files.length > FIND_LIMIT || ranked.length >= 100 };
}

/** Lines that contain the words, case ignored, across the project's text files. Secret and binary files are skipped. */
export async function findText(root: string, query: string): Promise<{ matches: Array<{ path: string; line: number; text: string }>; more: boolean }> {
  const needle = query.toLowerCase();
  const matches: Array<{ path: string; line: number; text: string }> = [];
  const files = (await listAllProjectFiles(root)).slice(0, TEXT_SEARCH_FILES);
  for (const file of files) {
    if (matches.length > FIND_LIMIT) break;
    if (isSecretFilePath(file)) continue;
    const real = await realPathWithin(root, path.join(root, file));
    if (real === null || isSecretFilePath(real)) continue;
    const info = await fs.stat(path.join(root, file)).catch(() => null);
    if (!info?.isFile() || info.size > TEXT_MAX_BYTES) continue;
    const buffer = await fs.readFile(path.join(root, file)).catch(() => null);
    if (!buffer || buffer.includes(0)) continue;
    const lines = buffer.toString('utf8').split(/\r?\n/);
    for (let index = 0; index < lines.length && matches.length <= FIND_LIMIT; index++) {
      const line = lines[index]!;
      if (line.toLowerCase().includes(needle)) matches.push({ path: file, line: index + 1, text: line.trim().slice(0, 240) });
    }
  }
  return { matches: matches.slice(0, FIND_LIMIT), more: matches.length > FIND_LIMIT };
}

/** Makes one change to the project's files, and keeps what is needed to put it back. */
export async function changeFile(root: string, change: FileChange): Promise<Outcome> {
  try {
    switch (change.do) {
      case 'write': return await write(root, change.path, change.content, change.hash);
      case 'create': return await create(root, change.path, change.content ?? '');
      case 'mkdir': return await makeFolder(root, change.path);
      case 'rename': return await relocate(root, change.path, change.nextPath, 'rename');
      case 'move': return await relocate(root, change.path, change.nextPath, 'move');
      case 'duplicate': return await duplicate(root, change.path, change.nextPath);
      case 'delete': return await remove(root, change.path);
      case 'undo': return await undo(root, change.undoId);
    }
  } catch (error) {
    console.error('[phone] a file change did not finish', error instanceof Error ? error.message : error);
    return fail(500, 'failed', 'That did not finish on your Mac. Check the file before you try again.');
  }
}

/** Keeps the change's undo copy, when it could be kept. A change that worked is never reported as failed for it. */
async function keepUndo(run: () => Promise<string>): Promise<string | undefined> {
  return run().catch(() => undefined);
}

async function write(root: string, relative: string, content: string, hash: string): Promise<Outcome> {
  const file = await locate(root, relative);
  if (!file.ok) return fail(file.status, 'refused', file.said);
  const info = await fs.stat(file.abs).catch(() => null);
  if (!info?.isFile()) return fail(404, 'missing', 'That file is no longer there. Save it as a new file instead.');
  const prior = await fs.readFile(file.abs);
  const current = sha256Text(prior.toString('utf8'));
  if (current !== hash) return { ok: false, code: 'conflict', status: 409, currentHash: current, said: 'It changed on your Mac since you opened it. Reload it, or save yours over it.' };
  const saved = await saveEditorFile(file.abs, { content, expectedHash: hash });
  if (!saved.ok) {
    if (saved.code === 'CONFLICT') return { ok: false, code: 'conflict', status: 409, currentHash: saved.currentHash ?? null, said: 'It changed on your Mac since you opened it. Reload it, or save yours over it.' };
    return fail(saved.status, 'refused', saved.error);
  }
  const after = await fingerprintOf(file.abs);
  const undoId = await keepUndo(() => recordUndo(root, { op: 'restore', path: file.rel, after }, (dir) => fs.writeFile(path.join(dir, 'item'), prior, { mode: 0o600 })));
  invalidate(root);
  return { ok: true, said: 'Saved.', hash: saved.hash, ...(undoId ? { undoId } : {}) };
}

async function create(root: string, relative: string, content: string): Promise<Outcome> {
  const file = await locate(root, relative);
  if (!file.ok) return fail(file.status, 'refused', file.said);
  if (Buffer.byteLength(content) > TEXT_MAX_BYTES) return fail(413, 'too_large', 'That is larger than 1.5 MB, so it cannot be made on the phone.');
  if (!(await isFolder(path.dirname(file.abs)))) return fail(409, 'no_folder', 'The folder it goes in is not there.');
  if (await exists(file.abs)) return fail(409, 'exists', `${base(file.rel)} already exists, so it was not replaced.`);
  try {
    await fs.writeFile(file.abs, content, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return fail(409, 'exists', `${base(file.rel)} already exists, so it was not replaced.`);
    throw error;
  }
  const after = await fingerprintOf(file.abs);
  const undoId = await keepUndo(() => recordUndo(root, { op: 'remove', path: file.rel, after }));
  invalidate(root);
  return { ok: true, said: `Made ${base(file.rel)}.`, ...(undoId ? { undoId } : {}) };
}

async function makeFolder(root: string, relative: string): Promise<Outcome> {
  const folder = await locate(root, relative);
  if (!folder.ok) return fail(folder.status, 'refused', folder.said);
  if (!(await isFolder(path.dirname(folder.abs)))) return fail(409, 'no_folder', 'The folder it goes in is not there.');
  if (await exists(folder.abs)) return fail(409, 'exists', `${base(folder.rel)} already exists, so it was not replaced.`);
  await fs.mkdir(folder.abs);
  const after = await fingerprintOf(folder.abs);
  const undoId = await keepUndo(() => recordUndo(root, { op: 'remove', path: folder.rel, after }));
  invalidate(root);
  return { ok: true, said: `Made the folder ${base(folder.rel)}.`, ...(undoId ? { undoId } : {}) };
}

async function relocate(root: string, from: string, to: string, kind: 'rename' | 'move'): Promise<Outcome> {
  const source = await locate(root, from);
  if (!source.ok) return fail(source.status, 'refused', source.said);
  const target = await locate(root, to);
  if (!target.ok) return fail(target.status, 'refused', target.said);
  if (source.abs === target.abs) return fail(400, 'same', 'It is already there.');
  if (target.abs.startsWith(`${source.abs}${path.sep}`)) return fail(400, 'into_self', 'A folder cannot go inside itself.');
  if (!(await exists(source.abs))) return fail(404, 'missing', 'That is no longer there.');
  // Readme.md to README.md: this disk calls them the same file, and it is the one being renamed.
  if ((await exists(target.abs)) && !(await sameItem(source.abs, target.abs))) return fail(409, 'exists', `${base(target.rel)} is already there, so nothing was replaced.`);
  if (!(await isFolder(path.dirname(target.abs)))) return fail(409, 'no_folder', 'The folder it goes to is not there.');
  await moveItem(source.abs, target.abs);
  const after = await fingerprintOf(target.abs);
  const undoId = await keepUndo(() => recordUndo(root, { op: 'move_back', from: target.rel, to: source.rel, after }));
  invalidate(root);
  const said = kind === 'rename' ? `Renamed to ${base(target.rel)}.` : `Moved to ${path.posix.dirname(target.rel) === '.' ? 'the project folder' : path.posix.dirname(target.rel)}.`;
  return { ok: true, said, ...(undoId ? { undoId } : {}) };
}

async function duplicate(root: string, from: string, to: string): Promise<Outcome> {
  const source = await locate(root, from);
  if (!source.ok) return fail(source.status, 'refused', source.said);
  const target = await locate(root, to);
  if (!target.ok) return fail(target.status, 'refused', target.said);
  if (!(await exists(source.abs))) return fail(404, 'missing', 'That is no longer there.');
  if (await exists(target.abs)) return fail(409, 'exists', `${base(target.rel)} already exists, so it was not replaced.`);
  if (!(await isFolder(path.dirname(target.abs)))) return fail(409, 'no_folder', 'The folder it goes in is not there.');
  // A copy of a folder leaves its secret files and version-control folders behind.
  await fs.cp(source.abs, target.abs, {
    recursive: true,
    errorOnExist: true,
    filter: (item) => {
      const relative = path.relative(source.root, item).split(path.sep).join('/');
      return !(isSecretFilePath(relative) || isProtectedWriteTarget(relative));
    },
  });
  const after = await fingerprintOf(target.abs);
  const undoId = await keepUndo(() => recordUndo(root, { op: 'remove', path: target.rel, after }));
  invalidate(root);
  return { ok: true, said: `Copied as ${base(target.rel)}.`, ...(undoId ? { undoId } : {}) };
}

async function remove(root: string, relative: string): Promise<Outcome> {
  const item = await locate(root, relative);
  if (!item.ok) return fail(item.status, 'refused', item.said);
  if (!(await exists(item.abs))) return fail(404, 'missing', 'That is already gone.');
  // The item is moved into the undo copy before the record is final, so a failed move leaves the item where it was.
  const undoId = await recordUndo(root, { op: 'put_back', to: item.rel }, (dir) => moveItem(item.abs, path.join(dir, 'item')));
  invalidate(root);
  return { ok: true, said: `Deleted ${base(item.rel)}.`, undoId };
}

async function undo(root: string, undoId: string): Promise<Outcome> {
  const record = await readUndo(undoId);
  if (!record || record.root !== root) return fail(404, 'gone', 'That change can no longer be undone.');
  const step = record.step;
  if (step.op === 'restore') {
    const file = await locate(root, step.path);
    if (!file.ok) return fail(file.status, 'refused', file.said);
    if (!(await exists(file.abs))) return fail(409, 'changed', 'The file is gone, so nothing was put back.');
    if ((await fingerprintOf(file.abs)) !== step.after) return fail(409, 'changed', 'It has changed since, so it was not put back. Your changes are safe.');
    const prior = await fs.readFile(path.join(undoDir(undoId), 'item'));
    await replaceFileText(file.abs, prior);
  } else if (step.op === 'move_back') {
    const from = await locate(root, step.from);
    if (!from.ok) return fail(from.status, 'refused', from.said);
    const to = await locate(root, step.to);
    if (!to.ok) return fail(to.status, 'refused', to.said);
    if (!(await exists(from.abs))) return fail(409, 'changed', 'It is no longer where it was moved to, so nothing was put back.');
    if ((await fingerprintOf(from.abs)) !== step.after) return fail(409, 'changed', 'It has changed since, so it was not put back. Your changes are safe.');
    if ((await exists(to.abs)) && !(await sameItem(from.abs, to.abs))) return fail(409, 'exists', `${base(to.rel)} is in its old place now, so nothing was replaced.`);
    await moveItem(from.abs, to.abs);
  } else if (step.op === 'put_back') {
    const to = await locate(root, step.to);
    if (!to.ok) return fail(to.status, 'refused', to.said);
    if (await exists(to.abs)) return fail(409, 'exists', `${base(to.rel)} is there now, so nothing was replaced.`);
    if (!(await isFolder(path.dirname(to.abs)))) return fail(409, 'no_folder', 'The folder it goes back in is not there.');
    await moveItem(path.join(undoDir(undoId), 'item'), to.abs);
  } else {
    const item = await locate(root, step.path);
    if (!item.ok) return fail(item.status, 'refused', item.said);
    if (!(await exists(item.abs))) return fail(409, 'changed', 'It is no longer there.');
    if ((await fingerprintOf(item.abs)) !== step.after) return fail(409, 'changed', 'It has changed since, so it was not removed. Your changes are safe.');
    await setAside(item.abs);
  }
  await forgetUndo(undoId);
  invalidate(root);
  return { ok: true, said: 'Put it back.' };
}
