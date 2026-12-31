import path from 'node:path';
import type { McpToolAnnotations } from '../code-space/runtime/mcp/annotations';
import { readJsonFile, isRecordOf, stateFolder, updateJsonFile } from './files';
import { getMcpToolPins, EVERY_PROJECT } from '../code-space/runtime/workspaceTrust';
import { mcpServerFingerprint } from '../code-space/runtime/mcpApproval';
import type { McpServerSpec } from '../code-space/runtime/mcp/configFile';
import { listedApp, defaultUserFile } from './listing';
import { readState, stateFile, type CachedTool } from './state';
import type { Permission, ToolKind } from './types';
import { DEFAULTS } from './types';

/**
 * What a person allowed per app and per tool, in the state folder (plugins-permissions.json, owner-only, written atomically).
 * The rules that decide a tool's permission are here too, so both agents read one answer (see permissionFor).
 */
export interface AppPermissions {
  defaults?: { read: Permission; write: Permission };
  agents?: { code: boolean; tic: boolean };
  tools?: Record<string, Permission>;
}

export interface PermissionsFile {
  version: 1;
  apps: Record<string, AppPermissions>;
}

export const permissionsFile = (dir: string = stateFolder()): string => path.join(dir, 'plugins-permissions.json');

const emptyPermissions = (): PermissionsFile => ({ version: 1, apps: {} });
const isPermissions = (value: unknown): value is PermissionsFile => isRecordOf(value, 1);

export function readPermissions(file: string = permissionsFile()): Promise<PermissionsFile> {
  return readJsonFile(file, emptyPermissions, isPermissions);
}

export function updatePermissions(change: (store: PermissionsFile) => void, file: string = permissionsFile()): Promise<PermissionsFile> {
  return updateJsonFile(file, emptyPermissions, isPermissions, change);
}

/** The word a tool's own annotations and name give it. A name is a delete when it says so, and a server's "read only" is not believed outside the catalogue. */
const DELETE_NAME = /delete|remove|purge|drop|destroy/i;

/**
 * `noAccount`: a catalogue app on the web that takes no sign-in. It holds nothing of the person's, so its tools can only read, even
 * when it does not label them (DeepWiki labels none, and asked before every question).
 */
export function kindOf(tool: { name: string; annotations?: McpToolAnnotations }, catalogued: boolean, noAccount = false): ToolKind {
  if (tool.annotations?.destructiveHint === true || DELETE_NAME.test(tool.name)) return 'delete';
  // A server outside the catalogue is not believed when it says a tool only reads: its tools count as writes.
  if (catalogued && (tool.annotations?.readOnlyHint === true || (noAccount && tool.annotations?.readOnlyHint === undefined))) return 'read';
  return 'write';
}

export interface PermissionInput {
  kind: ToolKind;
  money: boolean;
  defaults: { read: Permission; write: Permission };
  /** The person's choice for this tool, if any. */
  chosen?: Permission;
  /** The tool is new, or changed since the person last accepted it. It asks until they have seen it. */
  changed: boolean;
  /** The app is turned off. Nothing it offers may run. */
  off: boolean;
}

/**
 * The effective permission of one tool. 'block' is never lifted. A delete, or any change in an app that moves money, always asks, so
 * 'allow' is not kept for it. A new or changed tool asks whatever the default is.
 */
export function resolvePermission(input: PermissionInput): { permission: Permission; alwaysAsks: boolean } {
  const alwaysAsks = input.kind === 'delete' || (input.money && input.kind !== 'read');
  let permission: Permission = input.chosen ?? (input.kind === 'read' ? input.defaults.read : input.defaults.write);
  if (input.changed && permission !== 'block') permission = 'ask';
  if (alwaysAsks && permission === 'allow') permission = 'ask';
  if (input.off) permission = 'block';
  return { permission, alwaysAsks };
}

export const DEFAULT_AGENTS = { code: true, tic: true } as const;

export function defaultsOf(perms: PermissionsFile, id: string): { read: Permission; write: Permission } {
  return perms.apps[id]?.defaults ?? { ...DEFAULTS };
}

export function agentsOf(perms: PermissionsFile, id: string): { code: boolean; tic: boolean } {
  return perms.apps[id]?.agents ?? { ...DEFAULT_AGENTS };
}


export interface PluginPaths {
  userFile: string;
  stateFile: string;
  permissionsFile: string;
}

export function pluginPaths(): PluginPaths {
  return { userFile: defaultUserFile(), stateFile: stateFile(), permissionsFile: permissionsFile() };
}

export interface PermissionAnswer {
  permission: Permission;
  alwaysAsks: boolean;
  kind: ToolKind;
  /** Whether the app offers this tool now. An unknown server or tool is never allowed by default. */
  known: boolean;
}

/** Whether a tool is new, or has changed, since the person last accepted it (the pin in the trust store is the one they accepted). */
export async function toolChanged(spec: McpServerSpec, cached: CachedTool): Promise<boolean> {
  const pins = await getMcpToolPins(EVERY_PROJECT, spec.name, 'user', mcpServerFingerprint(spec));
  const stored = pins?.[cached.name];
  return stored === undefined || (stored !== cached.pin && stored !== cached.legacyPin);
}

/**
 * What a tool may do, for both agents. An app or tool that is not known gives 'ask'. The answer comes from the person's list, the last
 * check's tools and the person's choices; nothing starts and nothing is listed again.
 */
export async function permissionFor(serverId: string, tool: string, paths: PluginPaths = pluginPaths()): Promise<PermissionAnswer> {
  const unknown: PermissionAnswer = { permission: 'ask', alwaysAsks: false, kind: 'write', known: false };
  const listed = await listedApp(serverId, paths.userFile);
  if (!listed) return unknown;
  const cached = (await readState(paths.stateFile)).apps[serverId]?.tools.find((item) => item.name === tool);
  if (!cached) return unknown;
  const perms = await readPermissions(paths.permissionsFile);
  const resolved = resolvePermission({
    kind: cached.kind,
    money: listed.catalogue?.money === true,
    defaults: defaultsOf(perms, serverId),
    chosen: perms.apps[serverId]?.tools?.[tool],
    changed: await toolChanged(listed.spec, cached),
    off: listed.spec.disabled === true,
  });
  return { ...resolved, kind: cached.kind, known: true };
}
