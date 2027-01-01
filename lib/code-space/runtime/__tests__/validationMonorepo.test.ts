import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ValidationRunner } from '../validationRunner';

// Live probe P27 (pilot 3): the fix to packages/api was right, then the runtime validated at the repository root, where `npm run test`
// fails for a reason that has nothing to do with the change (the root script names a workspace the root never declared). The agent read
// that failure as its own and edited the root package.json. A change inside one package is now validated in that package.

let tmpDir: string | null = null;
afterEach(async () => {
  if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  tmpDir = null;
});

async function repo(files: Record<string, string>): Promise<string> {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-monorepo-'));
  for (const [name, body] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(tmpDir, name)), { recursive: true });
    await writeFile(path.join(tmpDir, name), body, 'utf8');
  }
  return tmpDir;
}

const pkg = (scripts: Record<string, string>, extra: Record<string, unknown> = {}) => JSON.stringify({ name: 'x', private: true, scripts, ...extra });
const MONOREPO = {
  'package.json': pkg({ test: 'npm test --workspace packages/web' }),
  'packages/api/package.json': pkg({ test: 'node --test' }),
  'packages/web/package.json': pkg({ test: 'node --test' }),
};
const detect = (root: string, changed: string[]) => new ValidationRunner().detectValidationCommands(root, changed);
const cwds = (commands: Array<{ cwd?: string }>, root: string) => commands.map((command) => path.relative(root, command.cwd ?? root) || '.');

describe('validation in a monorepo (live probe P27)', () => {
  it('validates in the package when every changed file is inside it', async () => {
    const root = await repo(MONOREPO);
    const commands = await detect(root, ['packages/api/src/price.mjs']);
    expect(commands.map((command) => [command.command, command.args.join(' ')])).toEqual([['npm', 'run test']]);
    expect(cwds(commands, root)).toEqual(['packages/api']);
  });

  it('validates in each package the changes touch, and the root test after them', async () => {
    const root = await repo(MONOREPO);
    expect(cwds(await detect(root, ['packages/api/src/a.mjs', 'packages/web/src/b.mjs']), root).sort()).toEqual(['.', 'packages/api', 'packages/web']);
  });

  it('validates at the root when a changed file is at the root, with or without a package change', async () => {
    const root = await repo(MONOREPO);
    expect(cwds(await detect(root, ['package.json']), root)).toEqual(['.']);
    // The root and the package it touches are both validated: each folder a change is in is checked.
    expect(cwds(await detect(root, ['package.json', 'packages/api/src/a.mjs']), root).sort()).toEqual(['.', 'packages/api']);
  });

  it('validates at the root when nothing changed, as before', async () => {
    const root = await repo(MONOREPO);
    expect(cwds(await detect(root, []), root)).toEqual(['.']);
  });

  it('uses the root when the package has no check of its own', async () => {
    const root = await repo({ ...MONOREPO, 'packages/api/package.json': pkg({ start: 'node index.mjs' }) });
    expect(cwds(await detect(root, ['packages/api/src/price.mjs']), root)).toEqual(['.']);
  });

  it('finds the nearest package for a file several folders down, and not a folder that is only a name', async () => {
    const root = await repo({ ...MONOREPO, 'packages/api/src/deep/er/x.mjs': 'export {};\n' });
    expect(cwds(await detect(root, ['packages/api/src/deep/er/x.mjs']), root)).toEqual(['packages/api']);
    // `packages/` has no package.json of its own, so a file directly in it belongs to the root.
    expect(cwds(await detect(root, ['packages/README.md']), root)).toEqual(['.']);
  });

  it('keeps the root package manager when the package has no lock file of its own', async () => {
    const root = await repo({ ...MONOREPO, 'pnpm-lock.yaml': '' });
    const commands = await detect(root, ['packages/api/src/price.mjs']);
    expect(commands.map((command) => command.command)).toEqual(['pnpm']);
  });

  it('gives a focused test run paths relative to the package', async () => {
    const root = await repo({ ...MONOREPO, 'packages/api/test/price.test.mjs': 'export {};\n' });
    const commands = await detect(root, ['packages/api/test/price.test.mjs']);
    const focused = commands.find((command) => command.args.includes('--'));
    expect(focused?.args).toEqual(['run', 'test', '--', 'test/price.test.mjs']);
  });

  it('a single-package repository is validated at its root, as before', async () => {
    const root = await repo({ 'package.json': pkg({ test: 'node --test' }), 'src/a.mjs': 'export {};\n' });
    expect(cwds(await detect(root, ['src/a.mjs']), root)).toEqual(['.']);
  });

  it('ignores a path that leaves the repository', async () => {
    const root = await repo(MONOREPO);
    expect(cwds(await detect(root, ['../outside/a.mjs']), root)).toEqual(['.']);
  });
});
