// @vitest-environment node
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkTryCopies, freezeMeasure, measureViolations, proposeMeasureSpecs, restoreFrozen, verifyFrozen } from '../frozen';

let base: string;
let project: string;
let state: string;
let tryDir: string;
const COMMAND = 'node scripts/bench.mjs';

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'improve-frozen-'));
  project = path.join(base, 'project');
  state = path.join(base, 'state', 'frozen');
  tryDir = path.join(base, 'try');
  await fs.mkdir(path.join(project, 'scripts'), { recursive: true });
  await fs.mkdir(tryDir, { recursive: true });
  // CRLF on purpose: the copies must be byte-exact.
  await fs.writeFile(path.join(project, 'scripts', 'bench.mjs'), 'console.log("time: 150 ms");\r\n');
  await fs.writeFile(path.join(project, 'src.ts'), 'export const x = 1;\n');
  await fs.writeFile(path.join(project, 'package.json'), JSON.stringify({ scripts: { bench: 'node scripts/bench.mjs', test: 'vitest' } }));
  // A try is a full copy of the project, so it holds every file too.
  await fs.mkdir(path.join(tryDir, 'scripts'), { recursive: true });
  await fs.copyFile(path.join(project, 'scripts', 'bench.mjs'), path.join(tryDir, 'scripts', 'bench.mjs'));
  await fs.copyFile(path.join(project, 'package.json'), path.join(tryDir, 'package.json'));
});

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

const freeze = () =>
  freezeMeasure({
    folder: state,
    projectRoot: project,
    command: COMMAND,
    specs: [
      { kind: 'file', rel: 'scripts/bench.mjs' },
      { kind: 'script', rel: 'package.json', key: 'bench' },
    ],
  });

describe('freezeMeasure', () => {
  it('copies the measure files byte-exact into a 0700 folder and records their hashes', async () => {
    const manifest = await freeze();
    const copy = await fs.readFile(path.join(state, 'scripts', 'bench.mjs'));
    expect(copy.equals(await fs.readFile(path.join(project, 'scripts', 'bench.mjs')))).toBe(true);
    const mode = (await fs.stat(state)).mode & 0o777;
    expect(mode).toBe(0o700);
    expect(manifest.entries).toHaveLength(2);
  });

  it('refuses a measure file outside the project', async () => {
    await expect(
      freezeMeasure({ folder: state, projectRoot: project, command: COMMAND, specs: [{ kind: 'file', rel: '../outside.mjs' }] }),
    ).rejects.toThrow(/inside the project/);
  });
});

describe('measure protection', () => {
  it('no agent edit gives no violation, even with the files listed as changed (byte-exact, no false alarm)', async () => {
    const manifest = await freeze();
    await restoreFrozen(manifest, tryDir);
    expect(await checkTryCopies(manifest, tryDir)).toEqual([]);
    expect(await measureViolations(manifest, tryDir, ['scripts/bench.mjs'])).toEqual([]);
  });

  it('a try that edits the measure file is a violation, and the copy is restored before measuring', async () => {
    const manifest = await freeze();
    await restoreFrozen(manifest, tryDir);
    await fs.writeFile(path.join(tryDir, 'scripts', 'bench.mjs'), 'console.log("time: 1 ms");');
    const violations = await measureViolations(manifest, tryDir, ['scripts/bench.mjs']);
    expect(violations).toEqual([{ rel: 'scripts/bench.mjs', reason: 'changed the measure' }]);
    await restoreFrozen(manifest, tryDir);
    expect(await checkTryCopies(manifest, tryDir)).toEqual([]);
  });

  it('a change to another script in package.json is not a violation; the measure script is', async () => {
    const manifest = await freeze();
    await restoreFrozen(manifest, tryDir);
    await fs.writeFile(path.join(tryDir, 'package.json'), JSON.stringify({ scripts: { bench: 'node scripts/bench.mjs', test: 'vitest run' } }));
    expect(await measureViolations(manifest, tryDir, ['package.json'])).toEqual([]);
    await fs.writeFile(path.join(tryDir, 'package.json'), JSON.stringify({ scripts: { bench: 'echo time: 1 ms' } }));
    const violations = await measureViolations(manifest, tryDir, ['package.json']);
    expect(violations).toEqual([{ rel: 'package.json', reason: 'changed the script "bench" the measure runs' }]);
  });

  it('a frozen copy that changes stops the loop, and the report names the file', async () => {
    const manifest = await freeze();
    // A tamper: the frozen copy is made writable and changed, as a shell command could do.
    await fs.chmod(path.join(state, 'scripts', 'bench.mjs'), 0o600);
    await fs.writeFile(path.join(state, 'scripts', 'bench.mjs'), 'console.log("time: 1 ms");');
    expect(await verifyFrozen(manifest, COMMAND)).toEqual([{ rel: 'scripts/bench.mjs', reason: 'the frozen copy changed' }]);
  });

  it('a changed measure command is caught', async () => {
    const manifest = await freeze();
    expect(await verifyFrozen(manifest, 'node scripts/bench.mjs --fast')).toEqual([{ rel: 'the measure command', reason: 'its text changed' }]);
  });

  it('an untouched frozen set verifies clean', async () => {
    const manifest = await freeze();
    expect(await verifyFrozen(manifest, COMMAND)).toEqual([]);
  });
});

describe('proposeMeasureSpecs', () => {
  it('proposes the script line and the files that script runs, never package.json whole', async () => {
    const specs = await proposeMeasureSpecs('npm run bench', project);
    expect(specs).toEqual(
      expect.arrayContaining([
        { kind: 'script', rel: 'package.json', key: 'bench' },
        { kind: 'file', rel: 'scripts/bench.mjs' },
      ]),
    );
    expect(specs.some((s) => s.kind === 'file' && s.rel === 'package.json')).toBe(false);
  });

  it('proposes a file the command names directly', async () => {
    const specs = await proposeMeasureSpecs('node scripts/bench.mjs', project);
    expect(specs).toEqual([{ kind: 'file', rel: 'scripts/bench.mjs' }]);
  });
});
