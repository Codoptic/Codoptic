import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { groupOf } from '../tidy/classify';
import { buildPlan, type Scanned } from '../tidy/plan';
import { guardFolder, resolveFolder, scanFolder } from '../tidy/scan';
import { planFolder } from '../tidy/planFolder';

const OLD = Date.parse('2026-01-01T00:00:00Z');
const NOW = Date.parse('2026-12-30T12:00:00Z');
const file = (name: string, extra: Partial<Scanned> = {}): Scanned => ({ name, path: `/root/${name}`, size: 10, mtimeMs: OLD, ...extra });
const planOf = (files: Scanned[], extra: Partial<Parameters<typeof buildPlan>[0]> = {}) =>
  buildPlan({ root: '/root', files, skipped: [], now: NOW, ...extra });

const dirs: string[] = [];
let stateDir: string;
async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
beforeEach(async () => {
  stateDir = await tempDir('tic-tidy-state-');
  process.env.CODOPTIC_STATE_DIR = stateDir;
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('grouping by meaning', () => {
  it('sorts files by name and type', () => {
    expect(groupOf('Screenshot 2026-12-01 at 10.00.00.png')).toBe('Screenshots');
    expect(groupOf('setup.dmg')).toBe('Installers');
    expect(groupOf('Invoice 4411.pdf')).toBe('Invoices and receipts');
    expect(groupOf('holiday.jpg')).toBe('Photos');
    expect(groupOf('notes.md')).toBe('Documents');
    expect(groupOf('budget.xlsx')).toBe('Spreadsheets');
    expect(groupOf('backup.zip')).toBe('Archives');
    expect(groupOf('clip.mp4')).toBe('Media');
    expect(groupOf('mystery.xyz')).toBeUndefined();
  });

  it('plans the moves and counts each group', () => {
    const result = planOf([file('Invoice 4411.pdf'), file('setup.dmg'), file('trip.jpg'), file('mystery.xyz')]);
    expect(result.moves.map((move) => move.to).sort()).toEqual(['Installers/setup.dmg', 'Invoices and receipts/Invoice 4411.pdf', 'Photos/trip.jpg']);
    expect(result.groups.find((group) => group.name === 'Photos')?.count).toBe(1);
    expect(result.leftAlone).toEqual([{ name: 'mystery.xyz', why: 'A kind of file Tic does not sort yet.' }]);
    expect(result.summary).toContain('3 to move');
  });
});

describe('planning rules', () => {
  it('renames a file when its destination name is already taken, never overwriting', () => {
    const result = planOf([file('Invoice.pdf')], { taken: (rel) => rel === 'Invoices and receipts/Invoice.pdf' });
    expect(result.moves[0]!.to).toBe('Invoices and receipts/Invoice (2).pdf');
    expect(result.moves[0]!.renamed).toMatch(/already exists/);
  });

  it('keeps one copy of exact duplicates by content and sends the rest to _Duplicates', () => {
    const hashes: Record<string, string> = { '/root/a.pdf': 'same', '/root/b.pdf': 'same', '/root/c.pdf': 'other' };
    const result = planOf([file('a.pdf', { size: 99 }), file('b.pdf', { size: 99 }), file('c.pdf', { size: 99 })], {
      hash: (item) => hashes[item.path],
    });
    expect(result.duplicates.map((move) => move.from)).toEqual(['b.pdf']);
    expect(result.duplicates[0]!.to).toBe('_Duplicates/b.pdf');
    expect(result.moves.map((move) => move.from).sort()).toEqual(['a.pdf', 'c.pdf']);
  });

  it('treats same-size files with different content as different', () => {
    const result = planOf([file('a.pdf', { size: 5 }), file('b.pdf', { size: 5 })], { hash: (item) => item.name });
    expect(result.duplicates).toEqual([]);
  });

  it('shortens very long names without splitting emoji, and keeps the extension', () => {
    const long = `${'🧾'.repeat(80)} invoice 🇦🇺 👨‍👩‍👧.pdf`;
    const result = planOf([file(long)]);
    const name = result.moves[0]!.to.split('/')[1] ?? '';
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
    expect(name.endsWith('.pdf')).toBe(true);
    expect(name.includes('\uFFFD')).toBe(false);
    expect(result.moves[0]!.renamed).toMatch(/shortened/);
  });

  it('does not cut a family emoji in half when shortening', () => {
    const result = planOf([file(`${'x'.repeat(190)}👨‍👩‍👧‍👦 end.pdf`)]);
    const name = result.moves[0]!.to.split('/')[1] ?? '';
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
    expect(name.endsWith('\u200d')).toBe(false);
  });

  it('leaves alone what it should, with a reason for each', () => {
    const result = planOf(
      [file('just-changed.pdf', { mtimeMs: NOW - 1000 }), file('Invoice.pdf'), file('trip.jpg')],
      { skipped: [{ name: 'Projects', why: 'A folder, left as it is.' }, { name: '.DS_Store', why: 'Hidden file, left alone.' }], leaveOut: ['Photos'] },
    );
    const why = Object.fromEntries(result.leftAlone.map((item) => [item.name, item.why]));
    expect(why.Projects).toBe('A folder, left as it is.');
    expect(why['.DS_Store']).toBe('Hidden file, left alone.');
    expect(why['just-changed.pdf']).toMatch(/last minute/);
    expect(why['trip.jpg']).toMatch(/Left out at your request \(Photos\)/);
    expect(result.moves.map((move) => move.from)).toEqual(['Invoice.pdf']);
  });
});

describe('scanning a folder', () => {
  it('resolves plain names to the person\'s folders and refuses nothing it should accept', () => {
    expect(resolveFolder('Downloads', '/Users/x')).toEqual({ root: '/Users/x/Downloads' });
    expect(resolveFolder('desktop', '/Users/x')).toEqual({ root: '/Users/x/Desktop' });
    expect(resolveFolder('~/Projects/Old', '/Users/x')).toEqual({ root: '/Users/x/Projects/Old' });
    expect(resolveFolder('/Users/x/Projects', '/Users/x')).toEqual({ root: '/Users/x/Projects' });
    expect(resolveFolder('  ', '/Users/x')).toEqual({ error: expect.stringMatching(/Say which folder/) });
  });

  it('refuses system folders, the home folder, hidden folders, Library and project folders', async () => {
    const home = await tempDir('tic-tidy-home-');
    await mkdir(path.join(home, 'Library'));
    await mkdir(path.join(home, '.codoptic'));
    await mkdir(path.join(home, 'Repo'));
    await mkdir(path.join(home, 'Repo', '.git'));
    expect(await guardFolder('/', home)).toMatch(/whole home folder/);
    expect(await guardFolder(home, home)).toMatch(/whole home folder/);
    expect(await guardFolder('/System/Library', home)).toMatch(/system/);
    expect(await guardFolder(path.join(home, 'Library'), home)).toMatch(/system/);
    expect(await guardFolder(path.join(home, '.codoptic'), home)).toMatch(/hidden/);
    expect(await guardFolder(path.join(home, 'Repo'), home)).toMatch(/inside a project with Git/);
    expect(await guardFolder(path.join(home, 'Missing'), home)).toMatch(/no folder/);
  });

  it('does not follow links out of the folder and reports them', async () => {
    const root = await tempDir('tic-tidy-links-');
    const outside = await tempDir('tic-tidy-outside-');
    await writeFile(path.join(outside, 'secret.pdf'), 'x');
    await symlink(path.join(outside, 'secret.pdf'), path.join(root, 'link.pdf'));
    await writeFile(path.join(root, 'real.pdf'), 'hello');
    await mkdir(path.join(root, 'Folder'));
    await mkdir(path.join(root, 'Tool.app'));
    await writeFile(path.join(root, '.hidden.pdf'), 'h');
    const scanned = await scanFolder(root);
    expect(scanned.files.map((item) => item.name)).toEqual(['real.pdf']);
    expect(scanned.folders.map((item) => item.name)).toEqual(['Folder']);
    const why = Object.fromEntries(scanned.skipped.map((item) => [item.name, item.why]));
    expect(why['link.pdf']).toMatch(/link, not followed/);
    expect(why['Tool.app']).toMatch(/app/);
    expect(why['.hidden.pdf']).toMatch(/Hidden/);
  });

  it('refuses a folder that is itself a link', async () => {
    const real = await tempDir('tic-tidy-real-');
    const parent = await tempDir('tic-tidy-parent-');
    await symlink(real, path.join(parent, 'linked'));
    expect(await guardFolder(path.join(parent, 'linked'), '/Users/nobody-here')).toMatch(/link/);
  });

  it('plans a 5,000-file folder in under 10 seconds', async () => {
    const root = await tempDir('tic-tidy-big-');
    const names = ['Invoice', 'Screenshot 2026-12-01 at 10.00', 'setup', 'photo', 'notes', 'budget', 'backup'];
    const exts = ['pdf', 'png', 'dmg', 'jpg', 'md', 'xlsx', 'zip'];
    await Promise.all(Array.from({ length: 5000 }, (_, index) => {
      const name = `${names[index % names.length]} ${index}.${exts[index % exts.length]}`;
      return writeFile(path.join(root, name), 'x'.repeat((index % 40) + 1));
    }));
    const past = new Date('2026-01-01T00:00:00Z');
    await Promise.all((await readdir(root)).map((name) => utimes(path.join(root, name), past, past)));
    const started = performance.now();
    const result = await planFolder(root, { now: NOW, home: '/Users/nobody-here', hash: true });
    const elapsed = performance.now() - started;
    expect(result.plan.moves.length + result.plan.duplicates.length + result.plan.leftAlone.length).toBe(5000);
    expect(elapsed).toBeLessThan(10_000);
    expect(result.plan.duplicates.length).toBeGreaterThan(0);
  }, 60_000);
});

describe('hashing for duplicates', () => {
  it('finds exact duplicates on disk by content', async () => {
    const root = await tempDir('tic-tidy-dupes-');
    await writeFile(path.join(root, 'one.pdf'), 'same words');
    await writeFile(path.join(root, 'copy of one.pdf'), 'same words');
    await writeFile(path.join(root, 'other.pdf'), 'diff words');
    const past = new Date('2026-01-01T00:00:00Z');
    for (const name of ['one.pdf', 'copy of one.pdf', 'other.pdf']) await utimes(path.join(root, name), past, past);
    const result = await planFolder(root, { now: NOW, home: '/Users/nobody-here', hash: true });
    // A name with no copy mark is kept: "copy of one.pdf" is the duplicate, whatever the order of the names.
    expect(result.plan.duplicates.map((move) => move.from)).toEqual(['copy of one.pdf']);
    expect(result.plan.duplicates[0]!.keptAs).toBe('one.pdf');
    expect(result.plan.moves.map((move) => move.from)).toEqual(['one.pdf', 'other.pdf']);
  });
});

describe('loose subfolders', () => {
  async function makeTree(entries: Record<string, string>): Promise<string> {
    const root = await tempDir('tic-tidy-tree-');
    for (const [rel, content] of Object.entries(entries)) {
      const full = path.join(root, rel);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content);
      await utimes(full, past, past);
    }
    for (const dirName of Object.keys(entries).map((rel) => rel.split('/')[0] ?? '')) {
      if (dirName) await utimes(path.join(root, dirName), past, past);
    }
    return root;
  }
  const past = new Date('2026-01-01T00:00:00Z');

  it('moves a subfolder that holds one kind of file as one item, and leaves a mixed one', async () => {
    const root = await makeTree({ 'Holiday/a.jpg': 'a', 'Holiday/b.jpg': 'bb', 'Work/plan.pdf': 'p', 'Work/budget.xlsx': 'x' });
    const { plan } = await planFolder(root, { now: NOW, home: '/Users/nobody-here', hash: true });
    const holiday = plan.moves.find((move) => move.from === 'Holiday');
    expect(holiday).toMatchObject({ to: 'Photos/Holiday', isDir: true });
    expect(plan.leftAlone.find((item) => item.name === 'Work')?.why).toMatch(/Mixed contents/);
  });

  it('leaves a folder with Git inside alone', async () => {
    const root = await makeTree({ 'Repo/.git/HEAD': 'ref', 'Repo/a.pdf': 'p' });
    const { plan } = await planFolder(root, { now: NOW, home: '/Users/nobody-here' });
    expect(plan.moves.find((move) => move.from === 'Repo')).toBeUndefined();
    expect(plan.leftAlone.find((item) => item.name === 'Repo')?.why).toMatch(/Git/);
  });

  it('does not reorganise inside a folder unless a depth is asked for', async () => {
    const root = await makeTree({ 'Mixed/a.jpg': 'a', 'Mixed/notes.md': 'n' });
    const shallow = (await planFolder(root, { now: NOW, home: '/Users/nobody-here', depth: 0 })).plan;
    expect(shallow.moves.map((move) => move.from)).toEqual([]);
    const deep = (await planFolder(root, { now: NOW, home: '/Users/nobody-here', depth: 1 })).plan;
    expect(deep.moves.map((move) => move.to).sort()).toEqual(['Mixed/Documents/notes.md', 'Mixed/Photos/a.jpg']);
  });

  it('reorganises only as deep as the depth asked for', async () => {
    const root = await makeTree({ 'Top/Deep/Inner/x.jpg': 'x', 'Top/y.md': 'y', 'Top/Deep/z.md': 'z' });
    const plan = (await planFolder(root, { now: NOW, home: '/Users/nobody-here', depth: 1 })).plan;
    expect(plan.moves.map((move) => move.from)).toEqual(['Top/y.md']);
    const deeper = (await planFolder(root, { now: NOW, home: '/Users/nobody-here', depth: 3 })).plan;
    expect(deeper.moves.map((move) => move.to).sort()).toEqual(['Top/Deep/Documents/z.md', 'Top/Deep/Inner/Photos/x.jpg', 'Top/Documents/y.md']);
  });

  it('gives two files with identical names one destination each, comparing names without case as macOS does', () => {
    // Two names that differ only by case cannot both sit in one folder on macOS, so the second must get a number.
    const result = planOf([file('Invoice.pdf'), file('INVOICE.pdf')]);
    const destinations = result.moves.map((move) => move.to.toLowerCase());
    expect(new Set(destinations).size).toBe(2);
    expect(result.moves.find((move) => move.from === 'INVOICE.pdf')?.renamed).toMatch(/already exists/);
  });
});
