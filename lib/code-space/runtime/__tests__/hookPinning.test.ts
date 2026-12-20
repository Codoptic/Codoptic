import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hookDigest } from '../userHooks';

// QA pass 2, QA2-10: a hook that names a script outside the project pins the script's bytes. Only an installed program
// (a real ELF, Mach-O or PE file) is left out, and a large script is hashed, not skipped.

let root: string;
let elsewhere: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'hookpin-root-'));
  elsewhere = await mkdtemp(path.join(os.tmpdir(), 'hookpin-out-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(elsewhere, { recursive: true, force: true });
});

/** Digest of a hook that runs `file`, before and after the file's bytes change. */
async function digestsAcross(file: string, before: Buffer, after: Buffer): Promise<[string, string]> {
  await writeFile(file, before);
  const entries = [{ command: file }];
  const first = await hookDigest(root, '{}', entries);
  await writeFile(file, after);
  return [first, await hookDigest(root, '{}', entries)];
}

const bytes = (...parts: Array<string | Buffer>) => Buffer.concat(parts.map((part) => (typeof part === 'string' ? Buffer.from(part, 'latin1') : part)));

function peFile(extra: string): Buffer {
  const header = Buffer.alloc(0x80);
  header.write('MZ', 0, 'latin1');
  header.writeUInt32LE(0x40, 0x3c);
  header.write('PE\0\0', 0x40, 'latin1');
  return bytes(header, extra);
}

describe('hook scripts outside the project are pinned', () => {
  it('pins a text script that merely starts with MZ', async () => {
    const [a, b] = await digestsAcross(path.join(elsewhere, 'hook.sh'), bytes('MZ=1\necho one\n'), bytes('MZ=1\necho two\n'));
    expect(a).not.toBe(b);
  });

  it('pins a script larger than the old size limit', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024, 'a');
    const changed = Buffer.from(big);
    changed[changed.length - 1] = 'b'.charCodeAt(0);
    const [a, b] = await digestsAcross(path.join(elsewhere, 'big-hook.sh'), big, changed);
    expect(a).not.toBe(b);
  });

  it('pins a Java class file, which also starts with the fat Mach-O magic', async () => {
    const klass = (tail: string) => bytes(Buffer.from('cafebabe00000034', 'hex'), tail);
    const [a, b] = await digestsAcross(path.join(elsewhere, 'Hook.class'), klass('one'), klass('two'));
    expect(a).not.toBe(b);
  });

  it('pins a file whose MZ header has no PE signature', async () => {
    const header = Buffer.alloc(0x80);
    header.write('MZ', 0, 'latin1');
    const [a, b] = await digestsAcross(path.join(elsewhere, 'fake.exe'), bytes(header, 'one'), bytes(header, 'two'));
    expect(a).not.toBe(b);
  });
});

describe('installed programs are left out, so an operating system update does not ask again', () => {
  it.each([
    ['an ELF file', (tail: string) => bytes(Buffer.from('7f454c4602010100', 'hex'), tail)],
    ['a 64-bit Mach-O file', (tail: string) => bytes(Buffer.from('cffaedfe0c000001', 'hex'), tail)],
    ['a fat Mach-O file', (tail: string) => bytes(Buffer.from('cafebabe00000002', 'hex'), tail)],
    ['a PE file with its signature', (tail: string) => peFile(tail)],
  ])('%s', async (_name, make) => {
    const [a, b] = await digestsAcross(path.join(elsewhere, 'program'), make('one'), make('two'));
    expect(a).toBe(b);
  });
});
