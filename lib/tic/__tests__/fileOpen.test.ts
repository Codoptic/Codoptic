/** Opening a Tic file in its own app on the Mac: only documents, real path checked again, anything that runs is shown in Finder instead. */
import { mkdtemp, rm, symlink, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTicFile, OPENS } from '../fileOpen';

let folder: string;
let outside: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-open-'));
  outside = await mkdtemp(path.join(os.tmpdir(), 'tic-open-out-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('opening a Tic file', () => {
  it('opens a document in its own app', async () => {
    await writeFile(path.join(folder, '計画.docx'), 'x');
    const run = vi.fn(async (_command: string, _args: string[]) => undefined);
    const res = await openTicFile(folder, '計画.docx', 'open', run);
    expect(res.ok).toBe(true);
    expect(run).toHaveBeenCalledWith('/usr/bin/open', [path.join(await realDir(folder), '計画.docx')]);
  });

  it('reveals a document in Finder', async () => {
    await writeFile(path.join(folder, 'plan.pdf'), 'x');
    const run = vi.fn(async (_command: string, _args: string[]) => undefined);
    expect((await openTicFile(folder, 'plan.pdf', 'reveal', run)).ok).toBe(true);
    expect(run.mock.calls[0]?.[1]).toContain('-R');
  });

  it.each(['run.app', 'run.command', 'run.sh', 'setup.pkg', 'page.html', 'page.htm', 'pic.svg', 'x.dmg', 'x.scpt', 'x.workflow', 'x.webloc', 'x.url', 'x.js', 'x.py', 'program', 'x.docm', 'x.xlsm', 'x.inetloc', 'x.fileloc', 'x.mobileconfig', 'x.PKG', '.hidden'])(
    'never opens %s: it is shown in Finder instead',
    async (name) => {
      await writeFile(path.join(folder, name), 'x');
      const run = vi.fn(async (_command: string, _args: string[]) => undefined);
      const res = await openTicFile(folder, name, 'open', run);
      expect(res.ok).toBe(true);
      expect(res).toMatchObject({ ok: true, action: 'reveal' });
      expect(run.mock.calls[0]?.[1]).toContain('-R');
    },
  );

  it('refuses a file outside the folder, and a link out of it', async () => {
    await writeFile(path.join(outside, 'secret.docx'), 'x');
    await symlink(path.join(outside, 'secret.docx'), path.join(folder, 'link.docx'));
    const run = vi.fn(async (_command: string, _args: string[]) => undefined);
    expect((await openTicFile(folder, '../' + path.basename(outside) + '/secret.docx', 'open', run)).ok).toBe(false);
    expect((await openTicFile(folder, 'link.docx', 'open', run)).ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses a folder and a missing file', async () => {
    await mkdir(path.join(folder, 'sub.docx'));
    const run = vi.fn(async (_command: string, _args: string[]) => undefined);
    expect((await openTicFile(folder, 'sub.docx', 'open', run)).ok).toBe(false);
    expect((await openTicFile(folder, 'none.docx', 'open', run)).ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('opens documents and media only', () => {
    for (const kind of ['app', 'command', 'sh', 'pkg', 'html', 'svg', 'docm', '']) expect(OPENS.has(kind)).toBe(false);
  });
});

async function realDir(dir: string): Promise<string> {
  const { realpath } = await import('node:fs/promises');
  return realpath(dir);
}
