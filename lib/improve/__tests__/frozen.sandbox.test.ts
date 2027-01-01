// @vitest-environment node
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSeatbeltProfile } from '../../code-space/runtime/sandboxRuntime';

const run = promisify(execFile);
const onMac = process.platform === 'darwin';
let base: string;
let frozenFile: string;
let projectFile: string;
let profile: string;

beforeAll(async () => {
  if (!onMac) return;
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'improve-sb-'));
  const home = path.join(base, 'home');
  const project = path.join(base, 'project');
  // The default state folder: ~/.codoptic, with the frozen copy of the measure inside it.
  frozenFile = path.join(home, '.codoptic', 'improve', 'loop-1', 'frozen', 'scripts', 'bench.mjs');
  projectFile = path.join(project, 'try', 'src.ts');
  await fs.mkdir(path.dirname(frozenFile), { recursive: true });
  await fs.mkdir(path.dirname(projectFile), { recursive: true });
  await fs.writeFile(frozenFile, 'original measure\n');
  await fs.writeFile(projectFile, 'original\n');
  profile = path.join(base, 'profile.sb');
  await fs.writeFile(profile, buildSeatbeltProfile({ root: project, home, network: false, stateFiles: [] }));
});

afterAll(async () => {
  if (base) await fs.rm(base, { recursive: true, force: true });
});

const shell = (script: string) => run('sandbox-exec', ['-f', profile, '/bin/sh', '-c', script]).then(
  () => 0,
  (error: { code?: number }) => error.code ?? 1,
);

describe.runIf(onMac)('frozen copies under the default state folder, inside the sandbox', () => {
  it('a command the agent runs cannot write the frozen measure (the shell is sandboxed)', async () => {
    const code = await shell(`echo tampered > '${frozenFile}'`);
    expect(code).not.toBe(0);
    expect(await fs.readFile(frozenFile, 'utf8')).toBe('original measure\n');
  });

  it('the same command can still write the project, so the sandbox is not simply shut', async () => {
    const code = await shell(`echo edited > '${projectFile}'`);
    expect(code).toBe(0);
    expect(await fs.readFile(projectFile, 'utf8')).toBe('edited\n');
  });
});
