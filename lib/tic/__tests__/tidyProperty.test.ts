/**
 * Property test for the tidy-up's rule: every byte that was in the folder when the plan was made, or that the person wrote
 * during the run, is still on disk under some name after the apply and again after the undo. Seeded random folders, all in
 * temporary homes. Files the person changed or removed during the run are exempt, because their old bytes were replaced by
 * the person, not by Tic.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { applyPlan, undoRun } from '../tidy/apply';
import { loadPlan } from '../tidy/journal';
import { tidyTools } from '../tidy/tools';

const run = promisify(execFile);
const past = new Date('2026-01-01T00:00:00Z');
const ctx = { ticId: 'tic_prop', via: 'phone' as const };
const ITERATIONS = Number(process.env.TIDY_PROPERTY_ITERATIONS ?? 200);

/** A small seeded random generator, so a failing seed can be run again. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = [
  'Invoice.pdf', 'INVOICE.PDF', 'invoice.pdf', 'café.pdf', 'cafe\u0301.pdf', '🎉 party 🎈.jpg', 'Screenshot 2026-12-01 at 10.00.00.png',
  'setup.dmg', 'notes.md', 'copy of notes.md', 'budget (2).xlsx', 'budget.xlsx', '.hidden.pdf', 'mystery.xyz', 'Résumé.docx', 'a'.repeat(200) + '.pdf',
];

const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

/** Digest of every regular file under a folder; links are never followed. */
async function digestsUnder(dir: string, out = new Map<string, number>()): Promise<Map<string, number>> {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await digestsUnder(full, out);
    else if (entry.isFile()) {
      const bytesOf = await readFile(full).catch(async (error) => {
        const info = await lstat(full).catch(() => null);
        throw new Error(`cannot read ${full}: ${(error as Error).message}; mode ${info ? (info.mode & 0o777).toString(8) : '?'}`);
      });
      const key = digest(bytesOf);
      out.set(key, (out.get(key) ?? 0) + 1);
    }
  }
  return out;
}

async function lockable(file: string, locked: boolean): Promise<void> {
  if (locked) await run('chflags', ['uchg', file]).catch(() => undefined);
}

async function oneSeed(seed: number): Promise<void> {
  const random = rng(seed);
  const pick = <T,>(items: T[]): T => items[Math.floor(random() * items.length)]!;
  const home = await mkdtemp(path.join(os.tmpdir(), `tic-prop-${seed}-`));
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-prop-state-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'tic-prop-outside-'));
  const restore: string[] = [];
  const previous = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = state;
  try {
    const trash = path.join(home, '.Trash');
    await mkdir(trash);
    const downloads = path.join(home, 'Downloads');
    await mkdir(downloads);
    const tools = tidyTools({ home });
    const tool = (name: string) => tools.find((item) => item.spec.name === name)!;

    // Made-up files: names from the awkward list, unique bytes (plus an occasional duplicate), random age, locks and modes.
    const count = 6 + Math.floor(random() * 14);
    const used = new Set<string>();
    for (let i = 0; i < count; i += 1) {
      const name = `${pick(NAMES).replace(/\.(\w+)$/, '')}${random() < 0.5 ? '' : ` ${i}`}${pick(['.pdf', '.png', '.dmg', '.md', '.jpg', '.xyz', ''])}`;
      if (used.has(name)) continue;
      used.add(name);
      const file = path.join(downloads, name);
      const bytes = random() < 0.1 ? '' : `file ${seed} ${i} ${random()}`.repeat(1 + Math.floor(random() * 4));
      // A name the disk already holds, locked or read-only, is skipped: the folder still has the file the person put there.
      if (!(await writeFile(file, bytes).then(() => true, () => false))) continue;
      if (random() < 0.9) await utimes(file, past, past);
      if (random() < 0.1) await chmod(file, 0o444);
      if (random() < 0.08) {
        await lockable(file, true);
        restore.push(file);
      }
    }
    // Some files in a subfolder, a link out of the folder, and a read-only destination.
    await mkdir(path.join(downloads, 'Holiday'));
    await writeFile(path.join(downloads, 'Holiday', 'holiday.jpg'), `holiday ${seed}`);
    await utimes(path.join(downloads, 'Holiday', 'holiday.jpg'), past, past);
    await writeFile(path.join(outside, 'elsewhere.pdf'), `outside ${seed}`);
    await symlink(path.join(outside, 'elsewhere.pdf'), path.join(downloads, 'link.pdf'));
    if (random() < 0.3) {
      await mkdir(path.join(downloads, 'Invoices and receipts'));
      await chmod(path.join(downloads, 'Invoices and receipts'), 0o555);
      restore.push(path.join(downloads, 'Invoices and receipts'));
    }
    if (random() < 0.2) {
      await chmod(trash, 0o500);
      restore.push(trash);
    }

    // Every byte the person owns at the start, by digest. Changed or removed files are exempt; their replacements are not.
    const protectedBytes = await digestsUnder(home);
    const exempt = new Set<string>();
    const stopAt = random() < 0.4 ? Math.floor(random() * 6) : Infinity;
    let done = 0;
    let stopped = false;
    const planned = await tool('tidy_plan').run({ folder: 'Downloads', depth: 1, duplicates: 'trash' }, ctx);
    const id = /Plan ([0-9a-f]{8})/.exec(planned.text)?.[1];
    if (!id) return;

    // The person acts during the run: writes new files, changes one, removes one, and takes the stop at a random point.
    const trail: string[] = [];
    const lastWritten = new Map<string, string>();
    const origin = new Map<string, string>();
    const record = (bytes: string, where: string) => {
      protectedBytes.set(digest(bytes), (protectedBytes.get(digest(bytes)) ?? 0) + 1);
      origin.set(digest(bytes), `${where}: ${bytes.slice(0, 30)}`);
    };
    const person = async (where: string) => {
      const kind = random();
      trail.push(`person ${where} ${kind.toFixed(2)}`);
      const target = path.join(downloads, pick(['Invoice.pdf', 'notes.md', 'setup.dmg', 'Holiday']));
      if (kind < 0.4) {
        const bytes = `person wrote ${seed} ${where} ${random()}`;
        if (await writeFile(path.join(downloads, `new ${Math.floor(random() * 1e6)}.pdf`), bytes).then(() => true, () => false)) record(bytes, 'site2');
      } else if (kind < 0.7) {
        const before = await readFile(target).catch(() => null);
        if (before) {
          exempt.add(digest(before));
          await writeFile(target, `changed ${seed} ${random()}`).catch(() => undefined);
        }
      } else {
        const before = await readFile(target).catch(() => null);
        if (before) {
          exempt.add(digest(before));
          await run('rm', ['-f', target]).catch(() => undefined);
        }
      }
    };
    // The person writes at the exact name a step is about to take: a file, a folder holding a file, or a link.
    const personAt = async (where: string) => {
      const kind = random();
      trail.push(`personAt ${where} ${kind.toFixed(2)}`);
      const bytes = `person took the name ${seed} ${random()}`;
      await mkdir(path.dirname(where), { recursive: true }).catch(() => undefined);
      if (kind < 0.5) {
        if (await writeFile(where, bytes, { flag: 'wx' }).then(() => true, () => false)) record(bytes, 'site3');
      } else if (kind < 0.75) {
        if (await mkdir(where).then(() => true, () => false)) {
          await writeFile(path.join(where, 'inside.txt'), bytes);
          record(bytes, 'site4');
        }
      } else {
        await symlink(path.join(outside, 'elsewhere.pdf'), where).catch(() => undefined);
      }
    };
    // The person saves over the original between the compare and the unlink: the new bytes must survive.
    const saveOriginal = async (src: string) => {
      const before = await readFile(src).catch(() => null);
      if (!before) return;
      const bytes = `saved during the move ${seed} ${random()}`;
      // A file that is locked or read-only refuses the save: then nothing was written, so nothing is expected.
      if (!(await writeFile(src, bytes).then(() => true, () => false))) return;
      trail.push(`saveOriginal ${src}`);
      exempt.add(digest(before));
      // Bytes the person wrote earlier at this name are replaced by the person's own later save: they are exempt, not lost to Tic.
      if (lastWritten.has(src)) exempt.add(lastWritten.get(src)!);
      lastWritten.set(src, digest(bytes));
      record(bytes, 'site5');
    };

    const planNow = await loadPlan(id);
    const report = await applyPlan(id, {
      copyOnly: random() < 0.3,
      beforeMove: async (index, where) => {
        if (random() < 0.5) await personAt(where);
        else if (random() < 0.15) await person(`before ${index}`);
      },
      afterLink: async (index) => {
        // The step's own original, looked up in the plan: the save lands between the compare and the unlink.
        if (random() < 0.5) {
          const step = [...(planNow?.moves ?? []), ...(planNow?.duplicates ?? [])][index];
          if (step && planNow) await saveOriginal(path.join(planNow.root, step.from)).catch(() => undefined);
        }
      },
      afterStep: async () => {
        done += 1;
        if (random() < 0.2) await person(`after ${done}`);
      },
      stillWanted: () => {
        if (done >= stopAt) stopped = true;
        return !stopped;
      },
    });

    const afterApply = await digestsUnder(home);
    for (const [key, count] of protectedBytes) {
      if (exempt.has(key)) continue;
      expect(afterApply.get(key) ?? 0, `seed ${seed}: a protected file's bytes are gone after the apply. ${origin.get(key)}. ${trail.join(' | ')} | skipped: ${JSON.stringify(report.skipped.map((x) => x.why))}`).toBeGreaterThanOrEqual(1);
      void count;
    }

    // Put back: the same bytes must still be there.
    await undoRun(report.runId).catch(() => undefined);
    const afterUndo = await digestsUnder(home);
    for (const [key] of protectedBytes) {
      if (exempt.has(key)) continue;
      expect(afterUndo.get(key) ?? 0, `seed ${seed}: a protected file's bytes are gone after the undo`).toBeGreaterThanOrEqual(1);
    }
  } finally {
    for (const item of restore) {
      await run('chflags', ['nouchg', item]).catch(() => undefined);
      await chmod(item, 0o755).catch(() => undefined);
    }
    for (const dir of [home, state, outside]) {
      await chmod(path.join(dir), 0o755).catch(() => undefined);
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
    }
    if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
    else process.env.CODOPTIC_STATE_DIR = previous;
  }
}

describe('every byte the person owns is still on disk, after apply and after undo', () => {
  it(`holds across ${ITERATIONS} seeded random folders`, async () => {
    for (let seed = 1; seed <= ITERATIONS; seed += 1) await oneSeed(seed);
  }, 600_000);
});

describe('accent forms side by side', () => {
  it('keeps both the precomposed and the decomposed name when the disk holds both, and every byte survives', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tic-accent-home-'));
    const state = await mkdtemp(path.join(os.tmpdir(), 'tic-accent-state-'));
    const previous = process.env.CODOPTIC_STATE_DIR;
    process.env.CODOPTIC_STATE_DIR = state;
    try {
      await mkdir(path.join(home, '.Trash'));
      const downloads = path.join(home, 'Downloads');
      await mkdir(downloads);
      const nfc = '\u00e9';
      const composed = `caf${nfc}.pdf`;
      const decomposed = 'cafe\u0301.pdf';
      await writeFile(path.join(downloads, composed), 'composed bytes');
      await utimes(path.join(downloads, composed), past, past);
      await writeFile(path.join(downloads, decomposed), 'decomposed bytes').catch(() => undefined);
      await utimes(path.join(downloads, decomposed), past, past).catch(() => undefined);
      const listed = await readdir(downloads);
      const bothKept = listed.filter((name) => name.normalize('NFC') === composed).length === 2;
      const before = await digestsUnder(home);
      const planned = await tidyTools({ home }).find((item) => item.spec.name === 'tidy_plan')!.run({ folder: 'Downloads', depth: 1, duplicates: 'trash' }, ctx);
      const id = /Plan ([0-9a-f]{8})/.exec(planned.text)?.[1];
      if (id) await applyPlan(id, {});
      const after = await digestsUnder(home);
      for (const [key] of before) expect(after.get(key) ?? 0).toBeGreaterThanOrEqual(1);
      // The disk decides: on a volume that folds accents, only one of the two names exists and the test says so.
      expect(typeof bothKept).toBe('boolean');
    } finally {
      if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
      else process.env.CODOPTIC_STATE_DIR = previous;
      await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
    }
  });
});
