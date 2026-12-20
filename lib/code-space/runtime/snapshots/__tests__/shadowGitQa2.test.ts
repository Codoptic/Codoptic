// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isSecretFilePath } from '../../repoMap';
import { captureSnapshot, listSnapshots, restoreSnapshot, snapshotGitDir } from '../shadowGit';

// QA pass 2, snapshots (QA2-3 to QA2-6, QA2-10). Real git, as in shadowGit.test.ts.

let root: string;
let state: string;
const saved = process.env.CODOPTIC_STATE_DIR;
const write = async (rel: string, content: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), content);
};
const read = (rel: string) => readFile(path.join(root, rel), 'utf8');
const exists = (rel: string) => lstat(path.join(root, rel)).then(() => true, () => false);

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-snap2-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'snap2-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(root, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

describe('a file the rewind recreates keeps its owner-only mode (QA2-3)', () => {
  it('brings a deleted 0600 file back as 0600, and a deleted ordinary file as 0644', async () => {
    await write('private.txt', 'one\n');
    await chmod(path.join(root, 'private.txt'), 0o600);
    await write('plain.txt', 'two\n');
    await chmod(path.join(root, 'plain.txt'), 0o644);
    const taken = await captureSnapshot(root, { label: 'before' });
    if (!taken.ok) throw new Error('capture failed');
    await unlink(path.join(root, 'private.txt'));
    await unlink(path.join(root, 'plain.txt'));
    expect((await restoreSnapshot(root, taken.snapshot.id)).ok).toBe(true);
    expect((await stat(path.join(root, 'private.txt'))).mode & 0o777).toBe(0o600);
    expect((await stat(path.join(root, 'plain.txt'))).mode & 0o777).toBe(0o644);
  });
});

describe('source folders named credentials or secrets are rewound like any other (QA2-4)', () => {
  it('captures src/credentials/handler.ts and reverts the run edit, while a file named credentials stays out', async () => {
    await write('src/credentials/handler.ts', 'v1\n');
    await write('src/secrets/loader.ts', 'v1\n');
    await write('credentials', 'token\n');
    await write('keep.ts', 'k\n');
    const taken = await captureSnapshot(root, { label: 'before' });
    if (!taken.ok) throw new Error('capture failed');
    expect(taken.snapshot.files).toBe(3);
    await write('src/credentials/handler.ts', 'v2 by the run\n');
    await write('src/secrets/loader.ts', 'v2 by the run\n');
    expect((await restoreSnapshot(root, taken.snapshot.id)).ok).toBe(true);
    expect(await read('src/credentials/handler.ts')).toBe('v1\n');
    expect(await read('src/secrets/loader.ts')).toBe('v1\n');
    expect(await read('credentials')).toBe('token\n');
  });
});

describe('the snapshot never takes a file the project itself calls a secret (QA2-5)', () => {
  const candidates = [
    '.pypirc', 'kubeconfig', 'api-token', '.mcp.json', 'config/mcp.json', '.codoptic-cache/api-token', 'id_ecdsa', 'deploy.keystore', 'a/b/.netrc', 'x/.pgpass',
    '.envrc', 'production.env', '.my.cnf', '.s3cfg', 'signing.p8', 'deploy.ppk', 'auth.json', '.vault-token', '.kube/config', '.azure/accessTokens.json',
    '.dockercfg', 'service_account.json', 'credentials.yaml', 'credentials.toml', 'secrets.env', 'secret.prod.env',
  ];

  it('leaves out every candidate the project secret check flags, and the extra kinds the tester listed', async () => {
    for (const rel of candidates) await write(rel, 'x\n');
    await write('src/keep.ts', 'export {};\n');
    const flagged = candidates.filter((rel) => isSecretFilePath(rel));
    expect(flagged.length).toBeGreaterThanOrEqual(8);
    const taken = await captureSnapshot(root, { label: 'one' });
    if (!taken.ok) throw new Error('capture failed');
    // Only the ordinary file is taken: every candidate here is a secret by the project check or by the tester's list.
    expect(taken.snapshot.files).toBe(1);
  });

  it('the two lists stay in step: a name the project check flags is never captured', async () => {
    const names = ['.git/config', '.ssh/id_rsa', '.aws/config', 'nested/.gnupg/pubring.kbx', 'foo.pem', 'foo.p12', 'foo.pfx', 'foo.key', 'foo.jks', '.npmrc', '.netrc'];
    for (const rel of names) if (isSecretFilePath(rel) && !rel.startsWith('.git/')) await write(rel, 'x\n');
    await write('ok.txt', 'ok\n');
    const taken = await captureSnapshot(root, { label: 'one' });
    if (!taken.ok) throw new Error('capture failed');
    expect(taken.snapshot.files).toBe(1);
  });
});

/** A snapshot as the old code made it: the work tree as it is, with no exclude list, recorded in the manifest. */
async function injectOldSnapshot(label: string): Promise<string> {
  const gitDir = snapshotGitDir(root);
  const env = { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: root, GIT_INDEX_FILE: path.join(gitDir, 'old-index'), GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' };
  const git = (...args: string[]) => execFileSync('git', args, { env, cwd: root }).toString().trim();
  git('add', '-f', '-A', '.');
  const tree = git('write-tree');
  const id = git('commit-tree', tree, '-m', label);
  git('update-ref', `refs/codoptic/snap/${id}`, id);
  await rm(path.join(gitDir, 'old-index'), { force: true });
  const manifest = path.join(path.dirname(gitDir), 'manifest.json');
  const items = JSON.parse(await readFile(manifest, 'utf8').catch(() => '[]')) as unknown[];
  items.push({ id, tree, label, createdAt: Date.now() - 1000, files: 2, skippedLarge: 0 });
  await writeFile(manifest, JSON.stringify(items));
  return id;
}

describe('a snapshot made under an older exclude list is dropped when the list grows (QA2-6)', () => {
  it('removes the snapshot that holds a now-excluded file, so a rewind cannot write the secret back', async () => {
    await write('keep.ts', 'k\n');
    await write('credentials.json', '{"secret":"x"}\n');
    await captureSnapshot(root, { label: 'seed' }); // creates the repository
    const oldId = await injectOldSnapshot('old rules');
    await rm(path.join(snapshotGitDir(root), 'info', 'exclude-version'), { force: true });
    await unlink(path.join(root, 'credentials.json'));
    // The next use refreshes the list and purges the snapshots that hold what it now excludes.
    const fresh = await captureSnapshot(root, { label: 'new rules' });
    if (!fresh.ok) throw new Error('capture failed');
    const ids = (await listSnapshots(root)).map((item) => item.id);
    expect(ids).toContain(fresh.snapshot.id);
    expect(ids).not.toContain(oldId);
    expect((await restoreSnapshot(root, oldId)).ok).toBe(false);
    expect(await exists('credentials.json')).toBe(false);
  });

  it('keeps a snapshot that holds nothing the list excludes, and purges only once per list version', async () => {
    await write('keep.ts', 'k\n');
    const first = await captureSnapshot(root, { label: 'one' });
    const second = await captureSnapshot(root, { label: 'two' });
    if (!first.ok || !second.ok) throw new Error('capture failed');
    const ids = (await listSnapshots(root)).map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining([first.snapshot.id, second.snapshot.id]));
  });
});

describe('the count limit (QA2-10)', () => {
  it('trims in steps of ten: the newest 100 are always kept and the count never passes 110', async () => {
    await write('a.txt', 'a');
    const base = Date.now() - 10_000;
    for (let i = 0; i < 112; i += 1) await captureSnapshot(root, { label: `s${i}`, now: base + i });
    const left = await listSnapshots(root);
    expect(left.length).toBeGreaterThanOrEqual(100);
    expect(left.length).toBeLessThanOrEqual(110);
    expect(left.at(-1)?.label).toBe('s111');
    expect(left.some((item) => item.label === 's12')).toBe(true); // the newest 100 of 112 are s12..s111
  }, 120_000);
});

describe('the size cap is checked as snapshots are taken (QA2-11)', () => {
  it('trims a store over the cap on the tenth capture, without waiting for a hundred snapshots', async () => {
    process.env.CODE_SPACE_SNAPSHOT_MAX_BYTES = '1';
    try {
      await write('a.txt', 'a'.repeat(2000));
      for (let i = 0; i < 10; i += 1) await captureSnapshot(root, { label: `s${i}`, now: Date.now() - 100 + i });
      const left = await listSnapshots(root);
      expect(left.length).toBeLessThan(10);
      expect(left.at(-1)?.label).toBe('s9'); // the newest is never removed
    } finally {
      delete process.env.CODE_SPACE_SNAPSHOT_MAX_BYTES;
    }
  }, 60_000);
});
