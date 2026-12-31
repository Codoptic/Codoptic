import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { guardFolder, scanFolder } from '../tidy/scan';
import { planFolder } from '../tidy/planFolder';

const dirs: string[] = [];
let home: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-guard-home-'));
  dirs.push(home);
  await mkdir(path.join(home, 'Downloads'));
  process.env.CODOPTIC_STATE_DIR = await mkdtemp(path.join(os.tmpdir(), 'tic-guard-state-'));
  dirs.push(process.env.CODOPTIC_STATE_DIR);
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('which folders Tic will tidy', () => {
  it('tidies an ordinary folder in the home folder', async () => {
    expect(await guardFolder(path.join(home, 'Downloads'), home)).toBeUndefined();
  });

  it('refuses the home folder as a whole, and the top of the disk', async () => {
    expect(await guardFolder(home, home)).toMatch(/whole home folder/);
    expect(await guardFolder('/', home)).toMatch(/whole home folder/);
  });

  it('refuses a link to a folder, and a folder reached through a link in the middle that leads to a system folder', async () => {
    await symlink(path.join(home, 'Downloads'), path.join(home, 'alias'));
    expect(await guardFolder(path.join(home, 'alias'), home)).toMatch(/link/);
    await symlink('/usr', path.join(home, 'sys'));
    expect(await guardFolder(path.join(home, 'sys', 'share'), home)).toMatch(/system folder/);
  });

  it('refuses the Library folder whatever the letter case: "library" is the same folder on this Mac', async () => {
    await mkdir(path.join(home, 'Library'));
    // On a case-sensitive disk (Linux) "library" is a folder of its own, so it is made here too; on this Mac the mkdir finds the same folder.
    await mkdir(path.join(home, 'library')).catch(() => undefined);
    expect(await guardFolder(path.join(home, 'Library'), home)).toMatch(/system folder/);
    expect(await guardFolder(path.join(home, 'library'), home)).toMatch(/system folder/);
    expect(await guardFolder(path.join(home, 'LIBRARY', 'Mail'), home)).toMatch(/system folder|no folder/);
  });

  it('refuses a folder inside a Git project, however far up the .git is', async () => {
    await mkdir(path.join(home, 'Work', 'app', '.git'), { recursive: true });
    await mkdir(path.join(home, 'Work', 'app', 'src', 'deep'), { recursive: true });
    expect(await guardFolder(path.join(home, 'Work', 'app', 'src', 'deep'), home)).toMatch(/inside a project with Git/);
  });

  it('refuses a folder that holds project files, until the person names it again', async () => {
    await mkdir(path.join(home, 'Work', 'site'), { recursive: true });
    await writeFile(path.join(home, 'Work', 'site', 'package.json'), '{}');
    const folder = path.join(home, 'Work', 'site');
    expect(await guardFolder(folder, home)).toMatch(/holds project files \(package\.json\)/);
    expect(await guardFolder(folder, home, { projectConfirmed: true })).toBeUndefined();
    await expect(planFolder(folder, { home, now: Date.now() })).rejects.toThrow(/project files/);
    await expect(planFolder(folder, { home, now: Date.now(), confirmProject: true })).resolves.toBeDefined();
  });

  it('leaves photo libraries and other package folders alone, in the guard and in the scan', async () => {
    const library = path.join(home, 'Downloads', 'Pictures.photoslibrary');
    await mkdir(path.join(library, 'originals'), { recursive: true });
    await mkdir(path.join(home, 'Downloads', 'Tool.app'));
    expect(await guardFolder(library, home)).toMatch(/library package/);
    const scanned = await scanFolder(path.join(home, 'Downloads'));
    expect(scanned.folders).toEqual([]);
    expect(scanned.skipped.map((item) => item.name)).toEqual(expect.arrayContaining(['Pictures.photoslibrary', 'Tool.app']));
  });
});
