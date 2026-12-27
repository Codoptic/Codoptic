// @vitest-environment node
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFolder, findFolders, FolderAction, insideHome, listFolders } from '../folders';

/** A home folder of its own, so nothing of the person's is read. */
let home = '';
const make = (...parts: string[]) => fs.mkdir(path.join(home, ...parts), { recursive: true });

beforeEach(async () => {
  // Not in the system's temporary folder, which may not hold projects.
  const cache = path.join(process.cwd(), '.codoptic-cache');
  await fs.mkdir(cache, { recursive: true });
  home = await fs.realpath(await fs.mkdtemp(path.join(cache, 'phone-home-')));
  vi.stubEnv('HOME', home);
  await Promise.all([make('Work', 'shop', '.git'), make('Work', 'shop', 'src', 'shopfront'), make('Work', 'notes'), make('.ssh'), make('.config', 'shop'), make('Library', 'shop'), make('Photos.photoslibrary'), make('Work', 'node_modules', 'shop')]);
  await fs.writeFile(path.join(home, 'Work', 'readme.md'), 'x');
  await fs.symlink('/private/etc', path.join(home, 'Work', 'elsewhere'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true });
});

describe('the Mac’s folders on the phone', () => {
  it('lists plain folders only, and marks a repository', async () => {
    expect((await listFolders('')).folders.map((item) => item.name)).toEqual(['Work']);
    expect(await listFolders('Work')).toEqual({ path: 'Work', more: false, folders: [{ name: 'notes', path: 'Work/notes', repo: false }, { name: 'shop', path: 'Work/shop', repo: true }] });
  });

  it.each(['..', '../..', 'Work/../..', '/etc', '.ssh', 'Library', 'Work/elsewhere', 'Work/node_modules', 'Work/readme.md', 'Work/none'])('refuses %s', async (below) => {
    await expect(insideHome(below)).rejects.toThrow();
    await expect(listFolders(below)).rejects.toThrow();
    await expect(createFolder(below, 'new')).rejects.toThrow();
  });

  it('finds a folder by part of its name, and never looks inside hidden places, packages or repositories', async () => {
    expect((await findFolders('SHO')).folders).toEqual([{ name: 'shop', path: 'Work/shop', repo: true }]);
    expect((await findFolders('zebra')).folders).toEqual([]);
  });

  it('makes a new project with its own git history, once', async () => {
    const made = await createFolder('Work', 'garden plan');
    expect(made).toBe(path.join(home, 'Work', 'garden plan'));
    expect((await fs.stat(path.join(made, '.git'))).isDirectory()).toBe(true);
    await expect(createFolder('Work', 'garden plan')).rejects.toThrow('already a folder');
  });

  it.each(['../up', 'a/b', '.hidden', '..', 'x:y', 'node_modules'])('refuses the name %s', async (name) => {
    await expect(createFolder('Work', name)).rejects.toThrow();
  });

  it('takes only what it knows', () => {
    const requestId = 'request-1234';
    expect(FolderAction.safeParse({ do: 'create', requestId, path: '', name: 'a' }).success).toBe(true);
    expect(FolderAction.safeParse({ do: 'create', requestId, path: '', name: '  ' }).success).toBe(false);
    expect(FolderAction.safeParse({ do: 'open', requestId, path: '' }).success).toBe(false);
    expect(FolderAction.safeParse({ do: 'delete', requestId, path: 'Work' }).success).toBe(false);
  });
});
