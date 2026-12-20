/**
 * Workspace trust for repository instruction files (audit SK-1).
 *
 * A repository's AGENTS.md, CLAUDE.md, .cursor/rules and folder-level rules are written by whoever wrote the
 * repository. A cloned project can use them to steer the agent. So they count as instructions only in a
 * workspace the user has trusted, the way Claude Code asks about a new folder. An untrusted workspace's files
 * are shown to the model as data, and never as system instructions.
 *
 * Trust is recorded outside the repository (the user's ~/.codoptic/trust.json, owner-only) and pinned to a hash
 * of the instruction files the user approved. Changing any of them revokes trust until the user approves again.
 * Corrupt or missing records mean untrusted (fail closed).
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeEqual } from '@/lib/security/apiToken';

export interface TrustableFile {
  path: string;
  content: string;
  /** Digest of the whole file, set when `content` is a cut of it, so a change past the cut still changes the hash (QA pass 3 X-10). */
  fullDigest?: string;
}

interface TrustRecord {
  instructionHash: string;
  trustedAt: string;
}

interface HookTrustRecord {
  digest: string;
  trustedAt: string;
}

interface McpApprovalRecord {
  fingerprint: string;
  approvedAt: string;
}

interface TrustStore {
  version: 1;
  workspaces: Record<string, TrustRecord>;
  /** Command hooks trusted per workspace, pinned to a digest of hooks.json and the files its commands name (audit H-01). */
  hooks?: Record<string, HookTrustRecord>;
  /** MCP servers approved per workspace and name, pinned to the server's fingerprint (Phase 2). */
  mcp?: Record<string, Record<string, McpApprovalRecord>>;
}

/** Hash of the instruction files, sorted by path, so the order files were read in does not matter. */
export function instructionHash(files: TrustableFile[]): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    hash.update(file.path).update('\u0000').update(file.fullDigest ?? file.content).update('\u0001');
  }
  return hash.digest('hex');
}

/** Where trust is recorded. Outside the repository, so a repository cannot grant itself trust. */
export function trustStorePath(): string {
  return process.env.CODOPTIC_TRUST_FILE || path.join(os.homedir(), '.codoptic', 'trust.json');
}

async function workspaceKey(root: string): Promise<string> {
  return fs.realpath(root).catch(() => path.resolve(root));
}

function isRecord(value: unknown): value is TrustRecord {
  return Boolean(value) && typeof value === 'object' && typeof (value as TrustRecord).instructionHash === 'string';
}

async function readStore(): Promise<TrustStore> {
  try {
    const parsed = JSON.parse(await fs.readFile(trustStorePath(), 'utf8')) as Partial<TrustStore>;
    if (parsed.version === 1 && parsed.workspaces && typeof parsed.workspaces === 'object') {
      const hooks = parsed.hooks && typeof parsed.hooks === 'object' ? (parsed.hooks as Record<string, HookTrustRecord>) : {};
      const mcp = parsed.mcp && typeof parsed.mcp === 'object' ? (parsed.mcp as TrustStore['mcp']) : {};
      return { version: 1, workspaces: parsed.workspaces as Record<string, TrustRecord>, hooks, mcp };
    }
  } catch {
    // Missing or unreadable: nothing is trusted.
  }
  return { version: 1, workspaces: {} };
}

/** Writes are serialised, so two decisions in one process cannot overwrite each other's record. */
let writeChain: Promise<void> = Promise.resolve();

async function updateStore(change: (store: TrustStore) => void): Promise<void> {
  const next = writeChain.then(async () => {
    const store = await readStore();
    change(store);
    const file = trustStorePath();
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(temp, file);
  });
  writeChain = next.catch(() => undefined);
  return next;
}

export async function isWorkspaceTrusted(root: string, hash: string): Promise<boolean> {
  const store = await readStore();
  const record = store.workspaces[await workspaceKey(root)];
  return isRecord(record) && safeEqual(record.instructionHash, hash);
}

/** The store must not sit inside the repository it grants trust to: a repository could otherwise write its own trust. */
function assertStoreOutside(root: string): void {
  const store = path.resolve(trustStorePath());
  const repo = path.resolve(root);
  if (store === repo || store.startsWith(repo + path.sep)) {
    throw new Error('The trust store must be outside the repository it grants trust to.');
  }
}

export async function grantWorkspaceTrust(root: string, hash: string): Promise<void> {
  assertStoreOutside(root);
  const key = await workspaceKey(root);
  await updateStore((store) => {
    store.workspaces[key] = { instructionHash: hash, trustedAt: new Date().toISOString() };
  });
}

export async function revokeWorkspaceTrust(root: string): Promise<void> {
  const key = await workspaceKey(root);
  await updateStore((store) => {
    delete store.workspaces[key];
  });
}

export async function isHookTrusted(root: string, digest: string): Promise<boolean> {
  const store = await readStore();
  const record = store.hooks?.[await workspaceKey(root)];
  return Boolean(record) && typeof record?.digest === 'string' && safeEqual(record.digest, digest);
}

export async function grantHookTrust(root: string, digest: string): Promise<void> {
  assertStoreOutside(root);
  const key = await workspaceKey(root);
  await updateStore((store) => {
    store.hooks = { ...(store.hooks ?? {}), [key]: { digest, trustedAt: new Date().toISOString() } };
  });
}

export async function revokeHookTrust(root: string): Promise<void> {
  const key = await workspaceKey(root);
  await updateStore((store) => {
    const hooks = { ...(store.hooks ?? {}) };
    delete hooks[key];
    store.hooks = hooks;
  });
}

/** Whether the user approved this MCP server, under this name, for this exact fingerprint (Phase 2). */
export async function isMcpServerApproved(root: string, name: string, fingerprint: string): Promise<boolean> {
  const store = await readStore();
  const record = store.mcp?.[await workspaceKey(root)]?.[name];
  return Boolean(record) && typeof record?.fingerprint === 'string' && safeEqual(record.fingerprint, fingerprint);
}

export async function grantMcpServerApproval(root: string, name: string, fingerprint: string): Promise<void> {
  assertStoreOutside(root);
  const key = await workspaceKey(root);
  await updateStore((store) => {
    const mcp = { ...(store.mcp ?? {}) };
    mcp[key] = { ...(mcp[key] ?? {}), [name]: { fingerprint, approvedAt: new Date().toISOString() } };
    store.mcp = mcp;
  });
}

export async function revokeMcpServerApproval(root: string, name: string): Promise<void> {
  const key = await workspaceKey(root);
  await updateStore((store) => {
    const mcp = { ...(store.mcp ?? {}) };
    const servers = { ...(mcp[key] ?? {}) };
    delete servers[name];
    mcp[key] = servers;
    store.mcp = mcp;
  });
}
