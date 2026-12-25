import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { HARDENED_GIT_ARGS } from '@/lib/security/gitSafety';
import { createHash } from 'node:crypto';
import { isRealPathInside } from '../filePaths';
import { isSecretFilePath } from '../repoMap';
import { processShared } from '@/lib/processShared';

/**
 * Whole-tree snapshots in a shadow git repository (parity: Claude Code checkpoints, OpenCode snapshots).
 *
 * The repository lives in the project's state folder, outside the project, and uses the project folder as its work
 * tree. The project's own `.git` is never read or written. A snapshot is the tree of every file the project's
 * `.gitignore` does not exclude, so it includes what the shell tool changed, which the per-file checkpoints cannot.
 *
 * What is left out, and why: the project's ignored files (build output, dependencies), anything that looks like a secret
 * (`.env*`, keys), files over a size limit, and nested repositories. A restore never touches those either, because
 * they are in neither tree. Every capture hashes the work tree into a temporary index, so a file that was ignored
 * later does not linger in snapshots.
 *
 * Safety of a restore: it takes a snapshot first (so the restore can be undone), checks every path before the first
 * write, replaces a symlink rather than writing through it, and recreates a snapshotted symlink only when it stays
 * inside the project.
 */
export interface SnapshotInfo {
  /** The commit id: 40 hex characters. */
  id: string;
  tree: string;
  runId?: string;
  label: string;
  createdAt: number;
  files: number;
  skippedLarge: number;
  /** Files that were owner-only when the snapshot was taken (a rewind that recreates one gives it that mode back). Capped. */
  privateFiles?: string[];
}

export type CaptureResult = { ok: true; snapshot: SnapshotInfo } | { ok: false; reason: string };
export interface RestoreResult {
  ok: true;
  restored: string[];
  deleted: string[];
  skipped: string[];
  undoSnapshotId: string;
}
/** A failed restore that had already taken its safety snapshot names it, so what was written before the failure can be undone. */
export type RestoreOutcome = RestoreResult | { ok: false; reason: string; undoSnapshotId?: string };
export interface SnapshotChange {
  path: string;
  status: 'added' | 'modified' | 'deleted';
}

const ID = /^[0-9a-f]{40}$/;
const GIT_TIMEOUT_MS = 60_000;
const DEFAULT_KEEP = 100;
const DEFAULT_MAX_AGE_DAYS = 30;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** The size cap, read each time so a test or an operator can set it. */
export const maxSnapshotBytes = () => numberFromEnv('CODE_SPACE_SNAPSHOT_MAX_BYTES', DEFAULT_MAX_BYTES);
/** The store's size is measured on every tenth capture, so a store with few but very large snapshots is still trimmed (QA2-11). */
const SIZE_CHECK_EVERY = 10;
const REF_PREFIX = 'refs/codoptic/snap/';

/** Patterns no snapshot may contain, whatever the project's .gitignore says. */
const ALWAYS_EXCLUDED = [
  '.git/', 'node_modules/', '.next/', '__pycache__/', '.venv/', 'venv/', '.DS_Store',
  '.env', '.env.*', '!.env.example', '!.env.sample', '!.env.template',
  '*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa', 'id_rsa.*', 'id_ed25519', 'id_ed25519.*', '*.keystore', '.npmrc', '.netrc',
  // The same kinds of file the project's own secret check refuses to read (QA SNAP-4). A copy of one outlives the project's edits.
  // A FILE named credentials or secrets, not a source folder of that name: the two `!` lines put the folders back (QA2-4).
  'credentials', 'secrets', '!credentials/', '!secrets/',
  'credentials.json', 'credentials.*.json', 'credentials.yaml', 'credentials.yml', 'credentials.toml', 'credentials.ini', 'credentials.xml',
  'secrets.json', 'secrets.yml', 'secrets.yaml', 'secrets.toml', 'secrets.env', 'secret*.env', '*.secret', '*.secrets',
  // Kinds the project's own check also refuses to read, and the ones the pass 2 tester found a snapshot still took (QA2-5).
  '.envrc', '*.env', 'kubeconfig', '.kube/', '.azure/', '.dockercfg', '.pypirc', '.my.cnf', '.s3cfg', '*.p8', '*.ppk', 'auth.json', '.vault-token',
  'api-token', 'mcp.json', '.mcp.json', '.codoptic-cache/', 'service_account*.json',
  '*.tfstate', '*.tfstate.*', '*.tfvars', '.aws/', '.ssh/', '.gnupg/', '.docker/config.json', '.pgpass', '.git-credentials', '.htpasswd', '*.kdbx',
  'service-account*.json', 'serviceaccount*.json', 'client_secret*.json', '*.jks', '*.asc',
];
const EXCLUDE_FILE_TEXT = `${ALWAYS_EXCLUDED.join('\n')}\n`;
/** Names the list and the secret-name filter together, so a change to either purges snapshots made under the old one (QA2-6). */
const RULE_VERSION = createHash('sha256').update(EXCLUDE_FILE_TEXT).update('|secret-filter-v1').digest('hex').slice(0, 16);

function numberFromEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : fallback;
}

export const maxSnapshotFiles = () => numberFromEnv('CODE_SPACE_SNAPSHOT_MAX_FILES', 30_000);
export const maxSnapshotFileBytes = () => numberFromEnv('CODE_SPACE_SNAPSHOT_MAX_FILE_BYTES', 5 * 1024 * 1024);

export function snapshotGitDir(root: string): string {
  return projectStatePath(root, 'snapshots', 'git');
}

function manifestPath(root: string): string {
  return projectStatePath(root, 'snapshots', 'manifest.json');
}

// ---- git ---------------------------------------------------------------------------------------------------------

interface GitOptions {
  input?: Buffer | string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

function runGit(root: string, args: string[], options: GitOptions = {}): Promise<Buffer> {
  const gitDir = snapshotGitDir(root);
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: os.tmpdir(),
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_AUTHOR_NAME: 'Codoptic',
    GIT_AUTHOR_EMAIL: 'snapshots@codoptic.invalid',
    GIT_COMMITTER_NAME: 'Codoptic',
    GIT_COMMITTER_EMAIL: 'snapshots@codoptic.invalid',
    ...(options.env ?? {}),
  };
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...HARDENED_GIT_ARGS, '--git-dir', gitDir, '--work-tree', root, ...args], {
      cwd: root,
      env: env as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`git ${args[0]} timed out`));
    }, options.timeoutMs ?? GIT_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`git ${args[0]} failed: ${Buffer.concat(err).toString('utf8').trim().split('\n')[0] ?? ''}`));
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input);
  });
}

const text = async (root: string, args: string[], options?: GitOptions) => (await runGit(root, args, options)).toString('utf8').trim();

async function ensureRepository(root: string): Promise<void> {
  const gitDir = snapshotGitDir(root);
  try {
    await fs.access(path.join(gitDir, 'HEAD'));
    // A repository made before a rule existed gets the current list, and its folder is kept private (QA SNAP-4, SNAP-5).
    await refreshRepositorySettings(gitDir);
    await purgeIfRulesChanged(root, gitDir);
    return;
  } catch {
    // First snapshot of this project.
  }
  await fs.mkdir(gitDir, { recursive: true, mode: 0o700 });
  await fs.chmod(gitDir, 0o700).catch(() => undefined);
  await runGit(root, ['init', '--quiet']);
  for (const [key, value] of [
    ['core.autocrlf', 'false'], ['core.safecrlf', 'false'], ['core.quotepath', 'false'], ['core.symlinks', 'true'], ['core.untrackedCache', 'false'],
    ['commit.gpgsign', 'false'], ['gc.auto', '0'], ['core.hooksPath', os.devNull],
  ] as const) await runGit(root, ['config', key, value]);
  await fs.mkdir(path.join(gitDir, 'info'), { recursive: true });
  await fs.writeFile(path.join(gitDir, 'info', 'exclude'), EXCLUDE_FILE_TEXT);
  await fs.writeFile(path.join(gitDir, 'info', 'exclude-version'), RULE_VERSION);
}

/**
 * Snapshots taken under an older exclude list may hold a file the list now excludes, and a rewind would write it back. When
 * the rule version changes, every snapshot whose tree holds an excluded path is removed (QA2-6). Run once per version.
 */
async function purgeIfRulesChanged(root: string, gitDir: string): Promise<void> {
  const versionFile = path.join(gitDir, 'info', 'exclude-version');
  if ((await fs.readFile(versionFile, 'utf8').catch(() => '')) === RULE_VERSION) return;
  const manifest = await readManifest(root);
  const doomed = new Set<string>();
  for (const item of manifest) {
    const names = (await runGit(root, ['ls-tree', '-r', '-z', '--name-only', item.tree]).catch(() => Buffer.alloc(0))).toString('utf8').split('\0').filter(Boolean);
    if (names.some((name) => isSecretFilePath(name))) {
      doomed.add(item.id);
      continue;
    }
    if (!names.length) continue;
    const ignored = await runGit(root, ['check-ignore', '--no-index', '-z', '--stdin'], { input: `${names.join('\0')}\0` }).catch(() => Buffer.alloc(0));
    if (ignored.length) doomed.add(item.id);
  }
  if (doomed.size) await finishRemoval(root, manifest, doomed);
  await fs.writeFile(versionFile, RULE_VERSION);
}

async function refreshRepositorySettings(gitDir: string): Promise<void> {
  await fs.chmod(gitDir, 0o700).catch(() => undefined);
  await fs.chmod(path.dirname(gitDir), 0o700).catch(() => undefined);
  const file = path.join(gitDir, 'info', 'exclude');
  if ((await fs.readFile(file, 'utf8').catch(() => '')) !== EXCLUDE_FILE_TEXT) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, EXCLUDE_FILE_TEXT);
  }
}

// ---- one capture at a time per project ---------------------------------------------------------------------------

const queues = processShared('shadowGit.queues', () => new Map<string, Promise<unknown>>());

function serialised<T>(root: string, task: () => Promise<T>): Promise<T> {
  const key = path.resolve(root);
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  queues.set(key, next.catch(() => undefined));
  return next;
}

// ---- manifest ----------------------------------------------------------------------------------------------------

async function readManifest(root: string): Promise<SnapshotInfo[]> {
  try {
    const raw = JSON.parse(await fs.readFile(manifestPath(root), 'utf8')) as unknown;
    return Array.isArray(raw) ? (raw as SnapshotInfo[]).filter((item) => ID.test(String(item?.id))) : [];
  } catch {
    return [];
  }
}

async function writeManifest(root: string, items: SnapshotInfo[]): Promise<void> {
  const file = manifestPath(root);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify(items));
  await fs.rename(temp, file);
}

// ---- hashing the work tree ---------------------------------------------------------------------------------------

interface TreeResult {
  tree: string;
  files: number;
  skippedLarge: number;
  privateFiles: string[];
}

const MAX_PRIVATE_FILES = 1000;

/** Hash every file the project does not ignore into a temporary index and write its tree. Nothing is committed. */
async function hashWorkTree(root: string): Promise<TreeResult | { reason: string }> {
  const listing = await runGit(root, ['ls-files', '-z', '-o', '--exclude-standard'], { env: { GIT_INDEX_FILE: path.join(snapshotGitDir(root), 'empty-index') } });
  const candidates = listing.toString('utf8').split('\0').filter(Boolean);
  if (candidates.length > maxSnapshotFiles()) return { reason: `This project has too many files to snapshot (${candidates.length}; the limit is ${maxSnapshotFiles()}). Raise CODE_SPACE_SNAPSHOT_MAX_FILES or ignore build folders.` };
  const limit = maxSnapshotFileBytes();
  const keep: string[] = [];
  const privateFiles: string[] = [];
  let skippedLarge = 0;
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const index = cursor++;
      if (index >= candidates.length) return;
      const rel = candidates[index]!;
      // The project's own secret check, on top of the exclude list: a name it refuses to read is never copied (QA2-5).
      if (isSecretFilePath(rel)) continue;
      try {
        const info = await fs.lstat(path.join(root, rel));
        if (info.isSymbolicLink() || (info.isFile() && info.size <= limit)) {
          keep.push(rel);
          if (info.isFile() && (info.mode & 0o077) === 0 && privateFiles.length < MAX_PRIVATE_FILES) privateFiles.push(rel);
        }
        else if (info.isFile()) skippedLarge += 1;
      } catch {
        // Gone while we looked.
      }
    }
  };
  await Promise.all(Array.from({ length: 32 }, worker));
  keep.sort();
  const gitDir = snapshotGitDir(root);
  // The persistent index remembers each file's size and times, so git skips the files that did not change (QA2-9: hashing all
  // 20,000 again took 1.5 s on every prompt). Another process holding it, or a damaged one, falls back to a temporary index.
  const persistent = path.join(gitDir, 'index.persist');
  try {
    const tree = await treeFromPersistentIndex(root, persistent, keep);
    return { tree, files: keep.length, skippedLarge, privateFiles: privateFiles.sort() };
  } catch (error) {
    // A lock another process holds is theirs; only an index that cannot be read is removed.
    if (!/\.lock|File exists/i.test(error instanceof Error ? error.message : '')) await fs.rm(persistent, { force: true });
  }
  const indexFile = path.join(gitDir, `index.${process.pid}.${Date.now()}.tmp`);
  try {
    if (keep.length) await runGit(root, ['update-index', '--add', '--replace', '-z', '--stdin'], { input: `${keep.join('\0')}\0`, env: { GIT_INDEX_FILE: indexFile } });
    const tree = await text(root, ['write-tree'], { env: { GIT_INDEX_FILE: indexFile } });
    return { tree, files: keep.length, skippedLarge, privateFiles: privateFiles.sort() };
  } finally {
    await fs.rm(indexFile, { force: true });
  }
}

/** Brings the persistent index to exactly `keep`: stale entries go, the rest is added (unchanged files are not read again). */
async function treeFromPersistentIndex(root: string, indexFile: string, keep: string[]): Promise<string> {
  const env = { GIT_INDEX_FILE: indexFile };
  const wanted = new Set(keep);
  const current = (await runGit(root, ['ls-files', '-z'], { env })).toString('utf8').split('\0').filter(Boolean);
  const stale = current.filter((name) => !wanted.has(name));
  if (stale.length) await runGit(root, ['update-index', '--force-remove', '-z', '--stdin'], { input: `${stale.join('\0')}\0`, env });
  // --replace: a file that became a folder (or the reverse) is a conflict git must resolve, not an error.
  if (keep.length) await runGit(root, ['update-index', '--add', '--replace', '-z', '--stdin'], { input: `${keep.join('\0')}\0`, env });
  return text(root, ['write-tree'], { env });
}

// ---- capture -----------------------------------------------------------------------------------------------------

/**
 * `abandoned` says the caller stopped waiting (the run started without this snapshot). A capture that finishes after that holds
 * files the run has already edited, so it is checked before anything is recorded and a late capture records nothing.
 */
export async function captureSnapshot(root: string, options: { runId?: string; label: string; now?: number; abandoned?: () => boolean }): Promise<CaptureResult> {
  return serialised(root, async () => {
    try {
      await ensureRepository(root);
      const hashed = await hashWorkTree(root);
      if ('reason' in hashed) return { ok: false as const, reason: hashed.reason };
      if (options.abandoned?.()) return { ok: false as const, reason: 'The snapshot finished after the run had started, so it was not kept.' };
      const createdAt = options.now ?? Date.now();
      const id = await text(root, ['commit-tree', hashed.tree, '-m', options.label.slice(0, 200) || 'snapshot'], {
        env: { GIT_AUTHOR_DATE: `${Math.floor(createdAt / 1000)} +0000`, GIT_COMMITTER_DATE: `${Math.floor(createdAt / 1000)} +0000` },
      });
      if (options.abandoned?.()) return { ok: false as const, reason: 'The snapshot finished after the run had started, so it was not kept.' };
      await runGit(root, ['update-ref', `${REF_PREFIX}${id}`, id]);
      const snapshot: SnapshotInfo = { id, tree: hashed.tree, ...(options.runId ? { runId: options.runId } : {}), label: options.label, createdAt, files: hashed.files, skippedLarge: hashed.skippedLarge, ...(hashed.privateFiles.length ? { privateFiles: hashed.privateFiles } : {}) };
      const manifest = await readManifest(root);
      manifest.push(snapshot);
      await writeManifest(root, manifest);
      // Past the count, or holding anything past the age limit, so retention does not wait for a hundred snapshots (QA SNAP-3).
      const oldest = Math.min(...manifest.map((item) => item.createdAt));
      if (manifest.length > DEFAULT_KEEP + 10 || manifest.length % SIZE_CHECK_EVERY === 0 || oldest < Date.now() - DEFAULT_MAX_AGE_DAYS * 86_400_000) await pruneLocked(root, {});
      return { ok: true as const, snapshot };
    } catch (error) {
      return { ok: false as const, reason: error instanceof Error ? error.message : 'the snapshot failed' };
    }
  });
}

export async function listSnapshots(root: string): Promise<SnapshotInfo[]> {
  return serialised(root, async () => (await readManifest(root)).sort((a, b) => a.createdAt - b.createdAt));
}

/** The newest snapshot taken for a run. */
export async function snapshotForRun(root: string, runId: string): Promise<SnapshotInfo | null> {
  const items = await listSnapshots(root);
  return items.filter((item) => item.runId === runId).at(-1) ?? null;
}

// ---- what changed ------------------------------------------------------------------------------------------------

interface RawChange {
  status: string;
  path: string;
  mode: string;
  sha: string;
}

function parseRaw(output: Buffer): RawChange[] {
  const parts = output.toString('utf8').split('\0');
  const changes: RawChange[] = [];
  for (let index = 0; index < parts.length - 1; index += 2) {
    const meta = parts[index]!;
    const file = parts[index + 1]!;
    const match = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])/.exec(meta);
    if (!match || !file) continue;
    changes.push({ status: match[5]!, path: file, mode: match[2]!, sha: match[4]! });
  }
  return changes;
}

async function knownSnapshot(root: string, id: string): Promise<SnapshotInfo | null> {
  if (!ID.test(id)) return null;
  return (await readManifest(root)).find((item) => item.id === id) ?? null;
}

export async function changesSince(root: string, id: string): Promise<SnapshotChange[] | null> {
  return serialised(root, async () => {
    const target = await knownSnapshot(root, id);
    if (!target) return null;
    await ensureRepository(root);
    const current = await hashWorkTree(root);
    if ('reason' in current) return null;
    const raw = parseRaw(await runGit(root, ['diff-tree', '-r', '-z', '--no-renames', target.tree, current.tree]));
    return raw
      .map((change): SnapshotChange => ({ path: change.path, status: change.status === 'A' ? 'added' : change.status === 'D' ? 'deleted' : 'modified' }))
      .sort((a, b) => a.path.localeCompare(b.path));
  });
}

// ---- restore -----------------------------------------------------------------------------------------------------

function safeRelative(rel: string): boolean {
  if (!rel || path.isAbsolute(rel) || rel.includes('\\') || rel.includes('\0')) return false;
  const parts = rel.split('/');
  return parts.every((part) => part && part !== '.' && part !== '..') && parts[0] !== '.git';
}

/** Make `dir` (relative to root) a real directory, replacing a symlink or file that sits in the way. */
async function ensureRealDirectory(root: string, relativeDir: string): Promise<void> {
  let current = root;
  for (const part of relativeDir.split('/').filter(Boolean)) {
    current = path.join(current, part);
    let info = await fs.lstat(current).catch(() => null);
    if (info && !info.isDirectory()) {
      await fs.rm(current, { force: true });
      info = null;
    }
    if (!info) await fs.mkdir(current);
  }
}

/**
 * True when `relative` is a folder that holds a file the current tree does not know: one that is ignored, excluded or too large,
 * so it is in neither snapshot and removing the folder would lose it for good (QA SNAP-2).
 */
async function holdsUnsavedContent(root: string, relative: string, currentTree: string): Promise<boolean> {
  const known = new Set((await runGit(root, ['ls-tree', '-r', '-z', '--name-only', currentTree, '--', `${relative}/`])).toString('utf8').split('\0').filter(Boolean));
  let seen = 0;
  const walk = async (dir: string): Promise<boolean> => {
    const entries = await fs.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (await walk(rel)) return true;
      } else if (!known.has(rel)) return true;
      seen += 1;
      if (seen > 5000) return true;
    }
    return false;
  };
  return walk(relative);
}

async function removeEmptyParents(root: string, relative: string): Promise<void> {
  let dir = path.dirname(path.join(root, relative));
  while (dir !== root && dir.startsWith(`${root}${path.sep}`)) {
    try {
      await fs.rmdir(dir);
    } catch {
      return;
    }
    dir = path.dirname(dir);
  }
}

export async function restoreSnapshot(root: string, id: string): Promise<RestoreOutcome> {
  const resolvedRoot = path.resolve(root);
  const target = await serialised(resolvedRoot, () => knownSnapshot(resolvedRoot, id));
  if (!target) return { ok: false, reason: 'That snapshot does not exist (it may have been removed to save space).' };
  // The safety snapshot makes the restore undoable. Without it, a restore could lose work for good.
  const safety = await captureSnapshot(resolvedRoot, { label: `Before restoring snapshot ${id.slice(0, 8)}` });
  if (!safety.ok) return { ok: false, reason: `Nothing was restored, because a safety snapshot could not be taken first: ${safety.reason}` };
  return serialised(resolvedRoot, async () => {
    try {
      const changes = parseRaw(await runGit(resolvedRoot, ['diff-tree', '-r', '-z', '--no-renames', safety.snapshot.tree, target.tree]));
      for (const change of changes) if (!safeRelative(change.path)) return { ok: false as const, reason: `Nothing was restored: the snapshot holds an unsafe path (${change.path}).` };
      const privateAtCapture = new Set(target.privateFiles ?? []);
      const deleted: string[] = [];
      const restored: string[] = [];
      const skipped: string[] = [];
      // Files created since the snapshot go first, so a directory the snapshot wants as a file is clear.
      for (const change of changes.filter((item) => item.status === 'D')) {
        const absolute = path.join(resolvedRoot, change.path);
        if (!(await isRealPathInside(resolvedRoot, path.dirname(absolute)))) {
          skipped.push(change.path);
          continue;
        }
        await fs.rm(absolute, { force: true, recursive: false }).catch(() => undefined);
        await removeEmptyParents(resolvedRoot, change.path);
        deleted.push(change.path);
      }
      for (const change of changes.filter((item) => item.status !== 'D')) {
        const absolute = path.join(resolvedRoot, change.path);
        const blob = await runGit(resolvedRoot, ['cat-file', 'blob', change.sha]);
        if (change.mode === '120000') {
          const linkTarget = blob.toString('utf8');
          const resolved = path.resolve(path.dirname(absolute), linkTarget);
          if (path.isAbsolute(linkTarget) || !(resolved === resolvedRoot || resolved.startsWith(`${resolvedRoot}${path.sep}`))) {
            skipped.push(change.path);
            continue;
          }
          await ensureRealDirectory(resolvedRoot, path.dirname(change.path) === '.' ? '' : path.dirname(change.path));
          await fs.rm(absolute, { force: true, recursive: true });
          await fs.symlink(linkTarget, absolute);
          restored.push(change.path);
          continue;
        }
        await ensureRealDirectory(resolvedRoot, path.dirname(change.path) === '.' ? '' : path.dirname(change.path));
        // Replace whatever is there, so a symlink is never written through.
        const existing = await fs.lstat(absolute).catch(() => null);
        if (existing?.isDirectory() && (await holdsUnsavedContent(resolvedRoot, change.path, safety.snapshot.tree))) {
          skipped.push(change.path);
          continue;
        }
        // Git keeps only the exec bit, so a file that is there keeps its other permissions (a 0600 file is not made world-readable).
        // A file the rewind must create has no mode on disk: use the owner-only mode the snapshot recorded for it, else 0644 (QA2-3).
        const kept = existing?.isFile() ? existing.mode & 0o777 : privateAtCapture.has(change.path) ? 0o600 : 0o644;
        const mode = change.mode === '100755' ? kept | 0o111 : existing?.isFile() ? kept & ~0o111 : kept;
        if (existing) await fs.rm(absolute, { force: true, recursive: existing.isDirectory() });
        await fs.writeFile(absolute, blob, { mode });
        await fs.chmod(absolute, mode);
        restored.push(change.path);
      }
      return { ok: true as const, restored: restored.sort(), deleted: deleted.sort(), skipped: skipped.sort(), undoSnapshotId: safety.snapshot.id };
    } catch (error) {
      return { ok: false as const, reason: error instanceof Error ? error.message : 'the restore failed', undoSnapshotId: safety.snapshot.id };
    }
  });
}

// ---- retention ---------------------------------------------------------------------------------------------------

async function directorySize(dir: string): Promise<number> {
  let total = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await directorySize(full);
    else total += (await fs.stat(full).catch(() => null))?.size ?? 0;
  }
  return total;
}

async function pruneLocked(root: string, options: { keep?: number; maxAgeDays?: number; maxBytes?: number; now?: number }): Promise<number> {
  const manifest = (await readManifest(root)).sort((a, b) => b.createdAt - a.createdAt);
  if (manifest.length <= 1) return 0;
  const keep = Math.max(1, options.keep ?? DEFAULT_KEEP);
  const cutoff = (options.now ?? Date.now()) - (options.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS) * 86_400_000;
  // Newest first. The newest snapshot is never removed.
  const doomed = new Set<string>();
  manifest.forEach((item, index) => {
    if (index > 0 && (index >= keep || item.createdAt < cutoff)) doomed.add(item.id);
  });
  const survivors = () => manifest.filter((item) => !doomed.has(item.id));
  if (doomed.size) await finishRemoval(root, manifest, doomed);
  let removed = doomed.size;
  const maxBytes = options.maxBytes ?? maxSnapshotBytes();
  while (survivors().length > 1 && (await directorySize(snapshotGitDir(root))) > maxBytes) {
    const oldest = survivors().at(-1)!;
    doomed.add(oldest.id);
    await finishRemoval(root, manifest, new Set([oldest.id]));
    removed += 1;
  }
  return removed;
}

async function finishRemoval(root: string, manifest: SnapshotInfo[], remove: Set<string>): Promise<void> {
  for (const id of remove) await runGit(root, ['update-ref', '-d', `${REF_PREFIX}${id}`]).catch(() => undefined);
  const left = (await readManifest(root)).filter((item) => !remove.has(item.id));
  await writeManifest(root, left);
  await runGit(root, ['reflog', 'expire', '--expire=now', '--all']).catch(() => undefined);
  await runGit(root, ['gc', '--prune=now', '--quiet'], { timeoutMs: 120_000 }).catch(() => undefined);
  void manifest;
}

/** Remove snapshots beyond the newest `keep`, older than `maxAgeDays`, or over `maxBytes` of disk. Returns how many went. */
export async function pruneSnapshots(root: string, options: { keep?: number; maxAgeDays?: number; maxBytes?: number; now?: number } = {}): Promise<number> {
  return serialised(root, async () => {
    try {
      return await pruneLocked(root, options);
    } catch {
      return 0;
    }
  });
}
