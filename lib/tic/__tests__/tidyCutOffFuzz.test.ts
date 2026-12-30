/**
 * Cut-off fuzz for the tidy-up. Each round builds a made-up folder with awkward contents in a temporary home, plans it, then
 * applies it while the run is killed at a random journal write (every write from that point fails, as a dead process would),
 * stopped inside a step, or hit by one failed write (a full disk). The person may change, delete, rename, create or squat a
 * name during the run. Then the run is finished or put back, and the test checks two things:
 *   1. Loss: every byte that was in the folder at the start is still on disk after the apply, unless the person changed or
 *      removed it.
 *   2. Undo: after the put-back, every file the person did not touch has the same name, size, times, mode and bytes as at the
 *      start, links are unchanged, and nothing Tic made is left behind (no copy names, no empty folders it created).
 * Seeds are printed on failure so a round can be run again with TIDY_FUZZ_SEED.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { applyPlan, resumeRun, testHooks, undoRun, type ApplyHooks } from '../tidy/apply';
import { savePlan, runOfPlan } from '../tidy/journal';
import { planFolder } from '../tidy/planFolder';

const run = promisify(execFile);
const ROUNDS = Number(process.env.TIDY_FUZZ_ROUNDS ?? 300);
const FIXED_SEED = process.env.TIDY_FUZZ_SEED ? Number(process.env.TIDY_FUZZ_SEED) : undefined;
const past = new Date('2026-01-01T00:00:00Z');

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
  'Invoice.pdf', 'INVOICE.pdf', 'café.pdf', 'cafe\u0301 menu.pdf', '🎉 party 🎈.jpg', 'Screenshot 2026-12-01 at 10.00.00.png',
  'setup.dmg', 'notes.md', 'budget (2).xlsx', '.hidden.pdf', 'Résumé.docx', 'trailing space.txt ', 'Movie.mp4.crdownload',
  'set.zip.part', '.Report.pdf.icloud', 'mystery.xyz', 'x'.repeat(200) + '.pdf', 'Photo 1.heic', 'Tax return 2026.pdf', 'Receipt 88.png',
];
const PACKAGES = ['Tool.app', 'Library.photoslibrary'];

type Entry = { kind: 'file'; digest: string; mtimeMs: number; mode: number } | { kind: 'link'; to: string } | { kind: 'dir' };

async function snapshot(dir: string, prefix = '', out = new Map<string, Entry>()): Promise<Map<string, Entry>> {
  for (const item of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const rel = prefix ? `${prefix}/${item.name}` : item.name;
    const full = path.join(dir, item.name);
    const info = await lstat(full);
    if (info.isSymbolicLink()) out.set(rel, { kind: 'link', to: await readlink(full) });
    else if (info.isDirectory()) {
      out.set(rel, { kind: 'dir' });
      await snapshot(full, rel, out);
    } else if (info.isFile()) {
      const digest = createHash('sha256').update(await readFile(full)).digest('hex');
      out.set(rel, { kind: 'file', digest, mtimeMs: info.mtimeMs, mode: info.mode & 0o777 });
    }
  }
  return out;
}

/** Digest counts of every regular file, so a copy made during the run still counts as its original's bytes. */
function countsOf(tree: Map<string, Entry>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of tree.values()) if (entry.kind === 'file') counts.set(entry.digest, (counts.get(entry.digest) ?? 0) + 1);
  return counts;
}

async function unlockAll(dir: string): Promise<void> {
  await run('/bin/chmod', ['-R', 'u+rwx', dir]).catch(() => undefined);
  await run('/usr/bin/chflags', ['-R', 'nouchg', dir]).catch(() => undefined);
}


async function oneRound(seed: number, mode: 'kill' | 'inside' | 'one-fail' | 'none', cutJournal: boolean): Promise<string[]> {
  const random = rng(seed);
  const pick = <T,>(items: T[]): T => items[Math.floor(random() * items.length)]!;
  const failures: string[] = [];
  const home = await mkdtemp(path.join(os.tmpdir(), `tic-fuzz-home-${seed}-`));
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-fuzz-state-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'tic-fuzz-outside-'));
  const previous = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = state;
  const root = path.join(home, 'Downloads');
  try {
    await mkdir(root);
    await mkdir(path.join(home, '.Trash'));
    const count = 8 + Math.floor(random() * 14);
    for (let i = 0; i < count; i += 1) {
      const base = pick(NAMES);
      const name = random() < 0.5 ? base : `${base.replace(/(\.\w+)?$/, '')} ${i}${/\.\w+$/.exec(base)?.[0] ?? ''}`;
      const file = path.join(root, name);
      const bytes = `file ${seed} ${i} ${random()}`.repeat(1 + Math.floor(random() * 3));
      if (!(await writeFile(file, bytes).then(() => true, () => false))) continue;
      if (random() < 0.9) await utimes(file, past, past);
      if (random() < 0.08) await chmod(file, 0o444);
      if (random() < 0.05) await run('/usr/bin/chflags', ['uchg', file]).catch(() => undefined);
    }
    // A duplicate pair, a package, a folder with a file in it, an outside link and a link that loops back into the folder.
    await writeFile(path.join(root, 'twin-a.pdf'), 'same bytes twin');
    await writeFile(path.join(root, 'twin-b.pdf'), 'same bytes twin');
    await utimes(path.join(root, 'twin-a.pdf'), past, past);
    await utimes(path.join(root, 'twin-b.pdf'), past, past);
    await mkdir(path.join(root, PACKAGES[0]!, 'Contents'), { recursive: true });
    await writeFile(path.join(root, PACKAGES[0]!, 'Contents', 'Info.plist'), `plist ${seed}`);
    await mkdir(path.join(root, PACKAGES[1]!));
    await writeFile(path.join(root, PACKAGES[1]!, 'library.db'), `library ${seed}`);
    await mkdir(path.join(root, 'Holiday'));
    await writeFile(path.join(root, 'Holiday', 'holiday.jpg'), `holiday ${seed}`);
    await writeFile(path.join(outside, 'elsewhere.pdf'), `outside ${seed}`);
    await symlink(path.join(outside, 'elsewhere.pdf'), path.join(root, 'link-out.pdf'));
    await symlink(root, path.join(root, 'Holiday', 'loop'));

    const before = await snapshot(root);
    const beforeCounts = countsOf(before);
    const { plan } = await planFolder(root, { now: Date.now(), home, hash: true });
    await savePlan(plan);

    // The person acts at random moments during the run. Their bytes are exempt from the loss check and the undo check.
    const exemptDigests = new Map<string, number>();
    const touched = new Set<string>();
    const created = new Set<string>();
    // Names the person changed, removed or renamed: a file with one of these names may stay at its new place, and that is right.
    const touchedNames = new Set<string>();
    const exempt = (digest: string) => exemptDigests.set(digest, (exemptDigests.get(digest) ?? 0) + 1);
    const person = async () => {
      if (random() < 0.5) return;
      const now = await snapshot(root);
      const files = [...now].filter(([, entry]) => entry.kind === 'file').map(([rel]) => rel);
      const kind = random();
      if (kind < 0.25) {
        const target = plan.moves.length ? pick(plan.moves).to : 'Squatted.pdf';
        const squat = path.join(root, target);
        if (!(await lstat(squat).then(() => true, () => false))) {
          await writeFile(squat, `squatted ${seed} ${random()}`).catch(() => undefined);
          created.add(target);
        }
      } else if (kind < 0.4) {
        const name = `person new ${Math.floor(random() * 1e6)}.pdf`;
        if (await writeFile(path.join(root, name), `person wrote ${seed} ${random()}`).then(() => true, () => false)) created.add(name);
      } else if (files.length) {
        const rel = pick(files);
        const file = path.join(root, rel);
        const digest = now.get(rel)!.kind === 'file' ? (now.get(rel) as { digest: string }).digest : '';
        touchedNames.add(path.basename(rel));
        if (kind < 0.55) {
          if (await writeFile(file, `changed ${seed} ${random()}`).then(() => true, () => false)) {
            exempt(digest);
            touched.add(digest);
          }
        } else if (kind < 0.7) {
          if (await unlink(file).then(() => true, () => false)) {
            exempt(digest);
            touched.add(digest);
          }
        } else if (kind < 0.85) {
          const renamed = path.join(root, `renamed ${Math.floor(random() * 1e6)} ${rel.slice(0, 20)}`);
          if (await rename(file, renamed).then(() => true, () => false)) {
            touched.add(digest);
            created.add(path.relative(root, renamed));
          }
        }
      }
    };

    let writes = 0;
    const killAt = mode === 'kill' || mode === 'one-fail' ? 1 + Math.floor(random() * 25) : Infinity;
    const crashAfterStep = mode === 'inside' ? Math.floor(random() * 5) : Infinity;
    const hooks: ApplyHooks = {
      afterStep: async (done) => {
        if (done === crashAfterStep) throw Object.assign(new Error('killed'), { code: 'KILLED' });
        await person();
      },
      beforeMove: async () => person(),
      afterLink: async () => {
        if (random() < 0.2) await person();
      },
      beforeCompare: async () => {
        if (random() < 0.2) await person();
      },
    };
    testHooks.beforeJournalWrite = () => {
      writes += 1;
      if (mode === 'kill' && writes >= killAt) {
        throw Object.assign(new Error('killed'), { code: 'KILLED' });
      }
      if (mode === 'one-fail' && writes === killAt) throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    };

    let runId: string | undefined;
    let applyError: unknown;
    try {
      const report = await applyPlan(plan.id, hooks);
      runId = report.runId;
    } catch (error) {
      applyError = error;
      runId = await runOfPlan(plan.id);
    } finally {
      testHooks.beforeJournalWrite = undefined;
    }
    if (mode === 'inside' && crashAfterStep === Infinity) expect(applyError).toBeUndefined();
        if (!runId) return failures;

    // A journal cut off in the middle of its last line, as a crash mid-write leaves it.
    if (cutJournal) {
      const journal = path.join(state, 'tic', 'tidy', 'runs', `${runId}.jsonl`);
      const text = await readFile(journal, 'utf8').catch(() => '');
      if (text.length > 4) await writeFile(journal, text.slice(0, text.length - 1 - Math.floor(random() * Math.min(60, text.length - 1))));
    }

    // Finish or put back, at random. Either way the loss check runs on the disk as it is now.
    const finishFirst = random() < 0.5;
    if (finishFirst) await resumeRun(runId, {}).catch((error: Error) => failures.push(`resume threw: ${error.message}`));
    const mid = await snapshot(root);
    const midCounts = countsOf(mid);
    for (const [digest, n] of beforeCounts) {
      const lost = (exemptDigests.get(digest) ?? 0);
      const have = midCounts.get(digest) ?? 0;
      // Copies Tic made are extra; a missing byte is a loss unless the person changed or removed that file.
      if (have + lost < n) failures.push(`LOSS after apply: a file's bytes are gone (digest ${digest.slice(0, 8)}, want ${n} have ${have} person ${lost})`);
    }

    const undone = await undoRun(runId, {}).catch((error: Error) => ({ error: error.message }) as const);
    if ('error' in undone) {
      failures.push(`undo threw: ${undone.error}`);
      return failures;
    }
    const after = await snapshot(root);
    const afterCounts = countsOf(after);
    for (const [digest, n] of beforeCounts) {
      const lost = exemptDigests.get(digest) ?? 0;
      if ((afterCounts.get(digest) ?? 0) + lost < n) failures.push(`LOSS after undo (digest ${digest.slice(0, 8)})`);
    }
    for (const [rel, entry] of before) {
      if (entry.kind === 'file' && touched.has(entry.digest)) continue;
      const now = after.get(rel);
      if (!now) {
        if (!touched.has(entry.kind === 'file' ? entry.digest : '')) failures.push(`UNDO missing name: ${rel}`);
        continue;
      }
      if (JSON.stringify(now) !== JSON.stringify(entry)) failures.push(`UNDO differs: ${rel} ${JSON.stringify(entry)} -> ${JSON.stringify(now)}`);
    }
    for (const [rel, entry] of after) {
      // A folder is judged by what is in it: a folder with files still in it is reported through those files.
      if (entry.kind === 'dir' && [...after.keys()].some((other) => other.startsWith(`${rel}/`))) continue;
      if (!before.has(rel) && !created.has(rel) && ![...touchedNames].some((name) => rel === name || rel.endsWith(`/${name}`) || rel.includes(`/${name}/`))) failures.push(`LEFTOVER after undo: ${rel}`);
    }
    if (failures.length && process.env.TIDY_FUZZ_DEBUG) {
      console.log("KEPT", JSON.stringify(undone.kept), "JOURNAL", (await readFile(path.join(state, "tic", "tidy", "runs", `${runId}.jsonl`), "utf8").catch(() => "")).split("\n").filter((l) => /twin|Receipt|"t":"(done|skip|undone|intent)"/.test(l)).map((l) => l.replace(/\/var\/folders[^"]*\/Downloads\//g, "")).join("\n"), "ENDJ");
    }
    return failures;
  } finally {
    await unlockAll(home);
    await unlockAll(outside);
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => undefined);
    await rm(outside, { recursive: true, force: true }).catch(() => undefined);
    await rm(state, { recursive: true, force: true }).catch(() => undefined);
    if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
    else process.env.CODOPTIC_STATE_DIR = previous;
  }
}

describe('tidy-up cut off at random moments', () => {
  it(`keeps every byte and puts back every untouched file over ${ROUNDS} rounds`, async () => {
    const modes = ['kill', 'inside', 'one-fail', 'none'] as const;
    const found: string[] = [];
    const seeds = FIXED_SEED ? [FIXED_SEED] : Array.from({ length: ROUNDS }, (_, index) => index + 1);
    for (const seed of seeds) {
      const mode = modes[(seed - 1) % modes.length]!;
      const failures = await oneRound(seed, mode, (seed - 1) % 3 === 0);
      for (const failure of failures) found.push(`seed ${seed} ${mode}: ${failure}`);
      if (found.length > 40) break;
    }
    expect(found, found.slice(0, 40).join('\n')).toEqual([]);
  }, 900_000);
});
