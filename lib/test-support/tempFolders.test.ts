// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { processGone, removeFolder, sweepLeftFolders } from './tempFolders';

const gonePid = () => spawnSync(process.execPath, ['-e', '0']).pid;
let base: string;
beforeEach(() => { base = mkdtempSync(path.join(os.tmpdir(), 'sweep-')); });

describe('the temporary folder of a test file', () => {
  it('os.tmpdir() is this file\'s own folder, named for this process', () => {
    expect(path.basename(os.tmpdir())).toMatch(new RegExp(`^codoptic-t${process.pid}-\\d+$`));
    expect(base.startsWith(os.tmpdir())).toBe(true);
  });

  it('a program a test starts uses it too', () => {
    expect(execFileSync(process.execPath, ['-p', 'os.tmpdir()'], { encoding: 'utf8' }).trim()).toBe(os.tmpdir());
  });

  it('removes the folder of a run that is gone, and keeps that of one still going', () => {
    const gone = `codoptic-t${gonePid()}-1`;
    const live = `codoptic-t${process.pid}-7`;
    for (const name of [gone, live]) mkdirSync(path.join(base, name, 'deep'), { recursive: true });
    expect(sweepLeftFolders(base)).toEqual([gone]);
    expect(readdirSync(base)).toEqual([live]);
  });

  it('touches nothing else: other names, files and links stay', () => {
    const pid = gonePid();
    const names = [`codoptic-t${pid}`, `codoptic-t${pid}-1-mine`, `my-codoptic-t${pid}-1`, `codoptic-run-${pid}-1`, 'codoptic-tx-1'];
    for (const name of names) mkdirSync(path.join(base, name));
    writeFileSync(path.join(base, `codoptic-t${pid}-2`), 'a file');
    symlinkSync(path.join(base, names[0]!), path.join(base, `codoptic-t${pid}-3`));
    expect(sweepLeftFolders(base)).toEqual([]);
    expect(readdirSync(base)).toHaveLength(names.length + 2);
  });

  it('removes read-only folders and locked files a test made on purpose', () => {
    const folder = path.join(base, 'locked');
    mkdirSync(path.join(folder, 'inner'), { recursive: true });
    writeFileSync(path.join(folder, 'inner', 'kept.txt'), 'x');
    chmodSync(path.join(folder, 'inner'), 0o500);
    if (process.platform === 'darwin') execFileSync('/usr/bin/chflags', ['uchg', path.join(folder, 'inner', 'kept.txt')]);
    expect(removeFolder(folder)).toBe(true);
    expect(existsSync(folder)).toBe(false);
  });

  it('a process that cannot be proved gone counts as there', () => {
    expect(processGone(process.pid)).toBe(false);
    expect(processGone(1)).toBe(false);
    for (const odd of [0, -1, Number.NaN]) expect(processGone(odd)).toBe(false);
    expect(processGone(gonePid())).toBe(true);
  });
});
