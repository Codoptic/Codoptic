import { loadPluginServers } from './plugins';
import { fileSpec, loadMcpServers, type McpServerSpec, type RunServerSpec } from './configFile';
import { googleCodeSpec, GOOGLE_BUILTIN_NAME } from '../../../google/codeSpec';
import { microsoftCodeSpec, MICROSOFT_BUILTIN_NAME } from '../../../microsoft/codeSpec';
import { McpManager, type HeldMcpTool } from './manager';
import { defaultTokenStore, issuerIdentity, LoopbackOAuthProvider, TokenStore, tokenKey } from './oauth';
import { signInKeysFor } from './signInKey';
import { createPinnedFetch } from './ssrf';
import { moveLiteralHeaders, USER_MCP_FILE } from './userServers';
import type { FetchLike } from '@modelcontextprotocol/client';

/**
 * Where a login would send the browser. A run never starts a login (it has no one to ask); the address only has to be a valid
 * loopback URL for the provider, which uses the stored tokens and refreshes them.
 */
const RUN_REDIRECT = new URL('http://127.0.0.1/callback');

/**
 * Whether a run may start MCP servers at all. Instruction files that are not trusted yet keep every server off (F15). A workspace
 * with no instruction file has nothing to trust, so an empty list counts as trusted; before this, a project with only an
 * mcp.json never started an approved server and said nothing (live probe P37). Each server still needs its own approval, which
 * is bound to its exact configuration.
 */
export function mcpWorkspaceTrusted(instructions: ReadonlyArray<{ trusted?: boolean }>): boolean {
  return instructions.every((item) => item.trusted === true);
}

/** Code-only seams, never read from configuration: tests give a fetch that reaches a loopback fixture, a token store, and the servers. */
export interface RunMcpSeams {
  fetch?: FetchLike;
  tokenStore?: TokenStore;
  servers?: RunServerSpec[];
  /** Codoptic's own servers for this run. Defaults to the ones the person’s settings allow (googleCodeSpec). Tests pass their own. */
  builtins?: RunServerSpec[];
  /** Keeps a configured server only when this says so: the Plugins page switches an app off for the coding agent here (appRun.ts). */
  include?: (server: RunServerSpec) => boolean;
  /** A server that fails during the run, reported to the run so the person sees it (audit F3). */
  onFailure?: (server: string, reason: string) => void;
  /** Tools a server changed or added during the run, put to the person on a card (audit F2). */
  onHeld?: (server: string, held: HeldMcpTool[]) => Promise<boolean>;
}

/** The servers of a folder: its own files, the person's list and approved plugins. */
export async function configuredServers(root: string, userFile?: string): Promise<{ servers: McpServerSpec[]; findings: string[] }> {
  const config = await loadMcpServers(root, userFile);
  const plugins = await loadPluginServers(root, userFile);
  // A plugin cannot take a name the person's own servers use: the first one listed keeps it.
  const taken = new Set(config.servers.map((server) => server.name));
  const fresh = plugins.servers.filter((server) => !taken.has(server.name));
  const clashes = plugins.servers.filter((server) => taken.has(server.name)).map((server) => `plugin server ${server.name} is not used: the name is taken`);
  return { servers: [...config.servers, ...fresh], findings: [...config.findings, ...plugins.findings, ...clashes] };
}

/**
 * Starts the MCP servers for one run (MCP audit section 4 and F15). Only the project's and the user's configuration
 * files are read, strictly. A server starts only when the caller says the workspace is trusted and that server is
 * approved; the caller closes the returned manager when the run ends.
 *
 * A remote server gets the tokens the person authorised for it (QA pass 3 X-05): the provider reads this workspace's tokens for
 * that server name, so another server or another workspace never receives them. With no token, or one that cannot be refreshed,
 * the server answers 401 and gives no tools; the run does not start a login.
 */
export async function startRunMcp(
  root: string,
  workspaceTrusted: boolean,
  userFile?: string,
  seams: RunMcpSeams = {},
): Promise<{ manager: McpManager; findings: string[]; servers: RunServerSpec[] }> {
  const store = seams.tokenStore ?? defaultTokenStore();
  // A plain token typed into the person's own list is moved behind a reference first, so no run reads it from the file as text.
  if (!seams.servers) await moveLiteralHeaders(userFile ?? USER_MCP_FILE(), store).catch(() => undefined);
  // Plugin servers join only when the person approved that plugin's exact files (plugins.ts).
  const loaded = seams.servers
    ? { servers: seams.servers, findings: [] as string[] }
    : await configuredServers(root, userFile);
  // A file can never start a built-in server, and cannot take a built-in name: Codoptic's own entries are added below.
  const reserved = loaded.servers.filter((server) => server.transport === 'builtin' || server.name === GOOGLE_BUILTIN_NAME || server.name === MICROSOFT_BUILTIN_NAME);
  const fromFiles = loaded.servers.filter((server) => !reserved.includes(server));
  const reservedFindings = reserved.map((server) => `server ${server.name} is not used: the name belongs to Codoptic's own server`);
  const builtins = seams.builtins ?? (await defaultBuiltins());
  const withBuiltins = [...fromFiles, ...builtins];
  const servers = seams.include ? withBuiltins.filter((server) => seams.include?.(server)) : withBuiltins;
  // A person-list server reads its sign-in from the person-wide key once it has one (signInKey.ts), so the key is found before the run starts.
  const signInKeys = await signInKeysFor(store, root, servers.flatMap((server) => (fileSpec(server) ? [fileSpec(server)!] : [])));
  const manager = new McpManager({
    root,
    workspaceTrusted,
    secrets: store,
    servers,
    ...(seams.servers ? {} : { listedNow: async () => (await configuredServers(root, userFile)).servers }),
    ...(seams.onFailure ? { onFailure: seams.onFailure } : {}),
    ...(seams.onHeld ? { onHeld: seams.onHeld } : {}),
    remote: {
      ...(seams.fetch ? { fetch: seams.fetch } : {}),
      authProvider: (spec) =>
        new LoopbackOAuthProvider(store, signInKeys.get(spec.name) ?? tokenKey(root, spec.name), RUN_REDIRECT, undefined, {
          clientId: spec.oauth?.clientId,
          scope: spec.oauth?.scope,
          issuerOf: issuerIdentity(spec.url, seams.fetch ?? createPinnedFetch({ loopback: spec.scope === 'user' })),
        }),
    },
  });
  await manager.prepare();
  return { manager, findings: [...loaded.findings, ...reservedFindings], servers };
}

/** Codoptic's own servers the person's settings allow. Read from Tic's settings; none when Tic has not been set up. */
export async function defaultBuiltins(): Promise<RunServerSpec[]> {
  const { firstTic } = await import('../../../tic/store');
  const { readSettings } = await import('../../../tic/settings');
  const tic = await firstTic().catch(() => undefined);
  if (!tic) return [];
  const settings = await readSettings(tic.id);
  const specs = [googleCodeSpec(settings.google), microsoftCodeSpec(settings.microsoft)];
  return specs.filter((spec): spec is NonNullable<typeof spec> => spec !== undefined);
}
