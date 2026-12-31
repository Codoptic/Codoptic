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
import { withFileLock } from './fileLock';

export interface TrustableFile {
  path: string;
  content: string;
  /** Digest of the whole file, set when `content` is a cut of it, so a change past the cut still changes the hash (QA pass 3 X-10). */
  fullDigest?: string;
}

interface TrustRecord {
  instructionHash: string;
  trustedAt: string;
  /**
   * A digest of each file in the set the person approved, by path. The next question uses it to say which files are new or
   * changed since then, and shows only those in full (QA pass 3 X-08). Absent in a record written before this existed.
   */
  files?: Record<string, string>;
}

interface HookTrustRecord {
  digest: string;
  trustedAt: string;
}

interface McpApprovalRecord {
  fingerprint: string;
  approvedAt: string;
  /** Each tool's pin (a hash of its description and schema) as the person last accepted it. Absent until the server is first listed. */
  tools?: Record<string, string>;
}

interface TrustStore {
  version: 1;
  workspaces: Record<string, TrustRecord>;
  /** Command hooks trusted per workspace, pinned to a digest of hooks.json and the files its commands name (audit H-01). */
  hooks?: Record<string, HookTrustRecord>;
  /** MCP servers approved per workspace and name, pinned to the server's fingerprint (Phase 2). */
  mcp?: Record<string, Record<string, McpApprovalRecord>>;
  /** Plugins approved per workspace and plugin folder, pinned to the digest of the plugin's files (what the person was shown). */
  plugins?: Record<string, Record<string, { digest: string; approvedAt: string }>>;
}

/** Hash of the instruction files, sorted by path, so the order files were read in does not matter. */
export function instructionHash(files: TrustableFile[]): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    hash.update(file.path).update('\u0000').update(file.fullDigest ?? file.content).update('\u0001');
  }
  return hash.digest('hex');
}

/** The digest of one file for the per-file comparison: the digest of the whole file when the text was cut, else of the text. */
export function fileDigest(file: TrustableFile): string {
  return createHash('sha256').update(file.fullDigest ?? file.content).digest('hex');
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
      const plugins = parsed.plugins && typeof parsed.plugins === 'object' ? (parsed.plugins as TrustStore['plugins']) : {};
      return { version: 1, workspaces: parsed.workspaces as Record<string, TrustRecord>, hooks, mcp, plugins };
    }
  } catch {
    // Missing or unreadable: nothing is trusted.
  }
  return { version: 1, workspaces: {} };
}

/**
 * Writes are serialised, so two decisions cannot overwrite each other's record: the chain orders this process's writers and the
 * file lock orders them against another server on the same machine, which shares `~/.codoptic/trust.json`. Without the lock each
 * process read the old file and the later write dropped the earlier record, so a person's approval could vanish.
 */
let writeChain: Promise<void> = Promise.resolve();

async function updateStore(change: (store: TrustStore) => void): Promise<void> {
  const next = writeChain.then(async () => {
    const file = trustStorePath();
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await withFileLock(file, async () => {
      const store = await readStore();
      change(store);
      const temp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
      await fs.rename(temp, file);
    });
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

export async function grantWorkspaceTrust(root: string, hash: string, files?: Record<string, string>): Promise<void> {
  assertStoreOutside(root);
  const key = await workspaceKey(root);
  await updateStore((store) => {
    store.workspaces[key] = { instructionHash: hash, trustedAt: new Date().toISOString(), ...(files ? { files } : {}) };
  });
}

/** The per-file digests of the set this folder's person last approved, or none when nothing is approved or the record has no list. */
export async function approvedFileDigests(root: string): Promise<Record<string, string>> {
  const store = await readStore();
  const record = store.workspaces[await workspaceKey(root)];
  if (!isRecord(record) || !record.files || typeof record.files !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [file, digest] of Object.entries(record.files)) if (typeof digest === 'string') out[file] = digest;
  return out;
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

/** The scope a server came from. Only a server from the person's own list ('user') may use the person-wide record. */
export type McpApprovalScope = 'project' | 'user' | 'plugin';

/** The key a root's MCP approvals are kept under: the person-wide key for EVERY_PROJECT, else the folder's own key. */
async function mcpKey(root: string): Promise<string> {
  return root === EVERY_PROJECT ? EVERY_PROJECT : workspaceKey(root);
}

/**
 * The record that approves a server for this root and scope, as its key. A project's server (or a plugin's) is approved only by its
 * own folder's record. A server from the person's own list is approved by the person-wide record, or by its folder's record.
 * With a fingerprint, only a record for exactly that definition counts.
 */
function approvalKeyIn(store: TrustStore, own: string, name: string, scope: McpApprovalScope, fingerprint?: string): string | undefined {
  const candidates = scope === 'user' ? [EVERY_PROJECT, own] : [own];
  for (const key of candidates) {
    if (key === EVERY_PROJECT && scope !== 'user') continue;
    const record = store.mcp?.[key]?.[name];
    if (!record || typeof record.fingerprint !== 'string') continue;
    if (fingerprint !== undefined && !safeEqual(record.fingerprint, fingerprint)) continue;
    return key;
  }
  return undefined;
}

/**
 * Whether the person approved this MCP server, under this name, for this exact fingerprint (Phase 2). The scope says where the server
 * came from: the default, 'project', is the folder's own record only, so a project's server is never approved by the person-wide record.
 */
export async function isMcpServerApproved(root: string, name: string, fingerprint: string, scope: McpApprovalScope = 'project'): Promise<boolean> {
  const store = await readStore();
  return approvalKeyIn(store, await mcpKey(root), name, scope, fingerprint) !== undefined;
}

/**
 * Approves a server for a root. EVERY_PROJECT records the person's own list entry for every project; that is the only way its
 * server is approved for the person-wide record (see isMcpServerApproved).
 */
export async function grantMcpServerApproval(root: string, name: string, fingerprint: string): Promise<void> {
  if (root !== EVERY_PROJECT) assertStoreOutside(root);
  const key = await mcpKey(root);
  await updateStore((store) => {
    const mcp = { ...(store.mcp ?? {}) };
    const prior = mcp[key]?.[name];
    // The same configuration approved again keeps its tool pins. A different program or address starts afresh: its tools are pinned
    // the first time it is listed, as a newly approved server's are.
    const tools = prior && prior.fingerprint === fingerprint ? prior.tools : undefined;
    mcp[key] = { ...(mcp[key] ?? {}), [name]: { fingerprint, approvedAt: new Date().toISOString(), ...(tools ? { tools } : {}) } };
    store.mcp = mcp;
  });
}

/**
 * The tool pins the person last accepted for this server, or undefined before its first listing. The scope and fingerprint pick the
 * record the same way isMcpServerApproved does, so the pins come from the record that approves the server.
 */
export async function getMcpToolPins(root: string, name: string, scope: McpApprovalScope = 'project', fingerprint?: string): Promise<Record<string, string> | undefined> {
  const store = await readStore();
  const key = approvalKeyIn(store, await mcpKey(root), name, scope, fingerprint);
  const tools = key === undefined ? undefined : store.mcp?.[key]?.[name]?.tools;
  return tools && typeof tools === 'object' ? { ...tools } : undefined;
}

/**
 * Records tool pins for an approved server. With `merge`, the given pins replace those of the same tools and the rest are kept (the
 * person accepted these tools on a card); without it they replace all (the first listing). Only an approved server has a record to write to.
 */
export async function setMcpToolPins(
  root: string,
  name: string,
  pins: Record<string, string>,
  options: { merge?: boolean; fingerprint?: string; scope?: McpApprovalScope } = {},
): Promise<boolean> {
  if (root !== EVERY_PROJECT) assertStoreOutside(root);
  const own = await mcpKey(root);
  let written = false;
  await updateStore((store) => {
    const key = approvalKeyIn(store, own, name, options.scope ?? 'project', options.fingerprint);
    if (key === undefined) return;
    const record = store.mcp?.[key]?.[name];
    if (!record) return;
    const mcp = { ...(store.mcp ?? {}) };
    mcp[key] = { ...(mcp[key] ?? {}), [name]: { ...record, tools: options.merge ? { ...(record.tools ?? {}), ...pins } : { ...pins } } };
    store.mcp = mcp;
    written = true;
  });
  return written;
}

export async function revokeMcpServerApproval(root: string, name: string): Promise<void> {
  const key = await mcpKey(root);
  await updateStore((store) => {
    const mcp = { ...(store.mcp ?? {}) };
    const servers = { ...(mcp[key] ?? {}) };
    delete servers[name];
    mcp[key] = servers;
    store.mcp = mcp;
  });
}

/** Where a plugin in the person's own folder is approved: once, for every project. A project's plugin is approved for that project. */
export const EVERY_PROJECT = '*';
const pluginKey = async (root: string) => (root === EVERY_PROJECT ? EVERY_PROJECT : workspaceKey(root));

/** Whether the person approved this plugin folder, at exactly this digest of its files. A changed file asks again. */
export async function isPluginApproved(root: string, pluginDir: string, digest: string): Promise<boolean> {
  const store = await readStore();
  const record = store.plugins?.[await pluginKey(root)]?.[path.resolve(pluginDir)];
  return Boolean(record) && typeof record?.digest === 'string' && safeEqual(record.digest, digest);
}

export async function grantPluginApproval(root: string, pluginDir: string, digest: string): Promise<void> {
  if (root !== EVERY_PROJECT) assertStoreOutside(root);
  const key = await pluginKey(root);
  await updateStore((store) => {
    const plugins = { ...(store.plugins ?? {}) };
    plugins[key] = { ...(plugins[key] ?? {}), [path.resolve(pluginDir)]: { digest, approvedAt: new Date().toISOString() } };
    store.plugins = plugins;
  });
}

export async function revokePluginApproval(root: string, pluginDir: string): Promise<void> {
  const key = await pluginKey(root);
  await updateStore((store) => {
    const plugins = { ...(store.plugins ?? {}) };
    const mine = { ...(plugins[key] ?? {}) };
    delete mine[path.resolve(pluginDir)];
    plugins[key] = mine;
    store.plugins = plugins;
  });
}
