import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changeFile, findNames, findText, listFolder, readProjectFile } from '../projectFiles';
import { readUndo, pruneUndo, recordUndo, UNDO_MAX_CHANGES } from '../fileUndo';

// Temporary folders sit inside the checkout: the path guard refuses system temp folders as projects.
let root: string;
let outside: string;
let state: string;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const req = (n: number) => `request-${n}`;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-project-files-'));
  outside = `${root}-outside`;
  await mkdir(outside);
  state = await mkdtemp(path.join(process.cwd(), '.tmp-files-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  await mkdir(path.join(root, '.git'));
  await writeFile(path.join(root, '.git', 'config'), 'git');
  await mkdir(path.join(root, 'node_modules'));
  await writeFile(path.join(root, 'node_modules', 'x.js'), 'x');
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src', 'app.ts'), 'const one = 1;\nconst two = 2;\n');
  await writeFile(path.join(root, 'src', 'notes.md'), 'hello one\n');
  await writeFile(path.join(root, '.env'), 'TOKEN=secret');
  await writeFile(path.join(root, 'picture.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(path.join(outside, 'secret.txt'), 'outside');
});

afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

describe('listing a folder', () => {
  it('hides .git and build folders, leaves out secret files and says how many', async () => {
    const listed = await listFolder(root, '');
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.entries.map((entry) => entry.name)).toEqual(['src', 'picture.png']);
    expect(listed.leftOut).toBe(1);
  });

  it('refuses a folder that is outside the project, a secret folder and a link that escapes', async () => {
    await symlink(outside, path.join(root, 'escape'));
    expect((await listFolder(root, '../')).ok).toBe(false);
    expect((await listFolder(root, 'escape')).ok).toBe(false);
  });
});

describe('reading a file', () => {
  it('gives text with its hash, and a picture as base64 with its type', async () => {
    const text = await readProjectFile(root, 'src/app.ts');
    expect(text).toMatchObject({ ok: true, kind: 'text', hash: sha('const one = 1;\nconst two = 2;\n') });
    const picture = await readProjectFile(root, 'picture.png');
    expect(picture).toMatchObject({ ok: true, kind: 'image', contentType: 'image/png' });
  });

  it('refuses a secret file, a link to one, and text too large to edit', async () => {
    expect(await readProjectFile(root, '.env')).toMatchObject({ ok: false, status: 403 });
    await symlink(path.join(root, '.env'), path.join(root, 'notes.txt'));
    expect(await readProjectFile(root, 'notes.txt')).toMatchObject({ ok: false, status: 403 });
    await writeFile(path.join(root, 'big.txt'), 'a'.repeat(1_600_000));
    expect(await readProjectFile(root, 'big.txt')).toMatchObject({ ok: false, status: 413 });
  });

  it('refuses a path with a NUL byte and a path that escapes the project', async () => {
    expect((await readProjectFile(root, 'a\0b')).ok).toBe(false);
    expect((await readProjectFile(root, '../secret.txt')).ok).toBe(false);
  });
});

describe('changing a file', () => {
  it('refuses a save made from an old copy, and says the current hash', async () => {
    const result = await changeFile(root, { do: 'write', requestId: req(1), path: 'src/notes.md', content: 'new', hash: sha('stale') });
    expect(result).toMatchObject({ ok: false, code: 'conflict', status: 409, currentHash: sha('hello one\n') });
    expect(await readFile(path.join(root, 'src', 'notes.md'), 'utf8')).toBe('hello one\n');
  });

  it('saves with the hash read, and undo puts the old text back', async () => {
    const saved = await changeFile(root, { do: 'write', requestId: req(2), path: 'src/notes.md', content: 'changed', hash: sha('hello one\n') });
    expect(saved).toMatchObject({ ok: true, said: 'Saved.' });
    const undoId = (saved as { undoId?: string }).undoId!;
    expect(undoId).toBeTruthy();
    expect(await changeFile(root, { do: 'undo', requestId: req(3), undoId })).toMatchObject({ ok: true });
    expect(await readFile(path.join(root, 'src', 'notes.md'), 'utf8')).toBe('hello one\n');
    expect(await readUndo(undoId)).toBeNull();
  });

  it('undo refuses when the file changed since, and never overwrites it', async () => {
    const saved = (await changeFile(root, { do: 'write', requestId: req(4), path: 'src/notes.md', content: 'first', hash: sha('hello one\n') })) as { undoId: string };
    await writeFile(path.join(root, 'src', 'notes.md'), 'someone else');
    const undo = await changeFile(root, { do: 'undo', requestId: req(5), undoId: saved.undoId });
    expect(undo).toMatchObject({ ok: false, code: 'changed', status: 409 });
    expect(await readFile(path.join(root, 'src', 'notes.md'), 'utf8')).toBe('someone else');
  });

  it('never writes a secret, version-control or link-escaping path', async () => {
    expect(await changeFile(root, { do: 'create', requestId: req(6), path: '.git/hook' })).toMatchObject({ ok: false, status: 403 });
    expect(await changeFile(root, { do: 'write', requestId: req(7), path: '.env', content: 'x', hash: sha('TOKEN=secret') })).toMatchObject({ ok: false, status: 403 });
    await symlink(outside, path.join(root, 'link'));
    expect(await changeFile(root, { do: 'create', requestId: req(8), path: 'link/new.txt' })).toMatchObject({ ok: false, status: 400 });
    expect(await readFile(path.join(root, '.git', 'config'), 'utf8')).toBe('git');
  });

  it('create, rename and move never replace what exists', async () => {
    expect(await changeFile(root, { do: 'create', requestId: req(9), path: 'src/app.ts' })).toMatchObject({ ok: false, code: 'exists', status: 409 });
    expect(await changeFile(root, { do: 'rename', requestId: req(10), path: 'src/notes.md', nextPath: 'src/app.ts' })).toMatchObject({ ok: false, code: 'exists' });
    await mkdir(path.join(root, 'docs'));
    expect(await changeFile(root, { do: 'move', requestId: req(11), path: 'src/app.ts', nextPath: 'docs' })).toMatchObject({ ok: false, code: 'exists' });
    expect(await readFile(path.join(root, 'src', 'app.ts'), 'utf8')).toContain('const one');
  });

  it('a folder cannot move into itself', async () => {
    expect(await changeFile(root, { do: 'move', requestId: req(12), path: 'src', nextPath: 'src/inner' })).toMatchObject({ ok: false, code: 'into_self' });
  });

  it('delete moves the file into the undo copy, and undo brings it back', async () => {
    const deleted = (await changeFile(root, { do: 'delete', requestId: req(13), path: 'src/notes.md' })) as { ok: true; undoId: string };
    await expect(stat(path.join(root, 'src', 'notes.md'))).rejects.toThrow();
    expect(await changeFile(root, { do: 'undo', requestId: req(14), undoId: deleted.undoId })).toMatchObject({ ok: true });
    expect(await readFile(path.join(root, 'src', 'notes.md'), 'utf8')).toBe('hello one\n');
  });

  it('a copy of a folder leaves its secret files behind', async () => {
    await writeFile(path.join(root, 'src', '.env.local'), 'X=1');
    expect(await changeFile(root, { do: 'duplicate', requestId: req(15), path: 'src', nextPath: 'src-copy' })).toMatchObject({ ok: true });
    await expect(stat(path.join(root, 'src-copy', '.env.local'))).rejects.toThrow();
    expect(await readFile(path.join(root, 'src-copy', 'app.ts'), 'utf8')).toContain('const one');
  });
});

describe('finding', () => {
  it('finds names and lines, and never names or searches a secret file', async () => {
    expect((await findNames(root, 'env')).files.map((file) => file.path)).not.toContain('.env');
    const found = await findText(root, 'ONE');
    expect(found.matches.map((match) => `${match.path}:${match.line}`)).toEqual(expect.arrayContaining(['src/app.ts:1', 'src/notes.md:1']));
    expect(found.matches.some((match) => match.path === '.env')).toBe(false);
  });
});

describe('undo copies', () => {
  it('keeps at most the newest changes and drops the rest', async () => {
    const ids: string[] = [];
    for (let index = 0; index < UNDO_MAX_CHANGES + 2; index++) ids.push(await recordUndo(root, { op: 'put_back', to: `n${index}.txt` }));
    await pruneUndo();
    expect(await readUndo(ids[ids.length - 1]!)).not.toBeNull();
    expect(await readUndo(ids[0]!)).toBeNull();
    await expect(stat(path.join(state, 'file-undo'))).resolves.toBeTruthy();
    // Hundreds of small writes, one after the other: over 30 s on a machine that is busy with other work.
  }, 120_000);
});

describe('what a change must not disturb', () => {
  it('keeps a script runnable and a link a link, after a save and its undo', async () => {
    await writeFile(path.join(root, 'run.sh'), 'echo 1\n', { mode: 0o755 });
    await symlink('run.sh', path.join(root, 'link.sh'));
    const saved = await changeFile(root, { do: 'write', requestId: req(90), path: 'link.sh', content: 'echo 2\n', hash: sha('echo 1\n') });
    expect(saved).toMatchObject({ ok: true });
    expect((await lstat(path.join(root, 'link.sh'))).isSymbolicLink()).toBe(true);
    expect(await readFile(path.join(root, 'run.sh'), 'utf8')).toBe('echo 2\n');
    expect((await stat(path.join(root, 'run.sh'))).mode & 0o777).toBe(0o755);
  });

  it('does not open text that is not UTF-8, because a save would damage it', async () => {
    await writeFile(path.join(root, 'old.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    expect(await readProjectFile(root, 'old.txt')).toMatchObject({ ok: true, kind: 'binary' });
  });

  it('renames when only the capitals change', async () => {
    expect(await changeFile(root, { do: 'rename', requestId: req(91), path: 'src/notes.md', nextPath: 'src/NOTES.md' })).toMatchObject({ ok: true });
    expect(await readdir(path.join(root, 'src'))).toContain('NOTES.md');
  });

  it('offers files before a letter is typed', async () => {
    expect((await findNames(root, '')).files.length).toBeGreaterThan(0);
  });
});
