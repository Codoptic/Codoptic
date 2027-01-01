import { InstructionLoader } from '../instructionLoader';
import { isMcpServerApproved } from '../workspaceTrust';
import { mcpServerFingerprint } from '../mcpApproval';
import { loadMcpServers, type McpServerSpec } from './configFile';
import { defaultTokenStore, TokenStore } from './oauth';
import { signInKeyFor } from './signInKey';
import { serverConfigCard } from './manager';
import { defaultBuiltins, mcpWorkspaceTrusted, startRunMcp } from './runtime';
import { GOOGLE_UNTRUSTED_REASON } from '../../../google/codeSpec';
import { redactSecretText } from '@/lib/security/secrets';
import type { FetchLike } from '@modelcontextprotocol/client';

/**
 * What each configured server offers the agent right now, for the Tool servers screen. It starts the approved, turned-on
 * servers the way a run does, so a row says what a run would get: connected with N tools, needs sign-in, or the exact
 * failure. Nothing starts in a folder that is not trusted, and no token or header value is returned.
 */

export type ServerState = 'off' | 'needs_approval' | 'untrusted_folder' | 'needs_sign_in' | 'connected' | 'failed' | 'not_checked';

export interface ServerStatus {
  name: string;
  scope: 'project' | 'user' | 'plugin';
  transport: 'stdio' | 'http';
  /** The address without its path or query, or the program name. Never a header or an argument. */
  target: string;
  disabled: boolean;
  state: ServerState;
  tools: string[];
  /** Each tool with what the server says it does, so the row shows which tools may change things (audit decision 5). */
  toolDetails?: Array<{ name: string; changes: boolean; note: string }>;
  reason?: string;
  /** A server that needs approval: what it runs or connects to, and the fingerprint of exactly that, sent back to approve it. */
  approval?: { card: string; fingerprint: string };
  /** Remote servers only: whether a sign-in is stored on this computer. */
  signedIn?: boolean;
}

export interface ServerStatusOptions {
  /** Start the approved servers now, as a check or a run does. Off by default. */
  start?: boolean;
  userFile?: string;
  store?: TokenStore;
  fetchFn?: FetchLike;
  env?: Record<string, string | undefined>;
}

/** The part of an address a person needs to recognise it: its scheme and host, never a path, query or user name. */
export function displayTarget(spec: McpServerSpec): string {
  if (spec.transport === 'stdio') return spec.command.split('/').pop() ?? spec.command;
  return spec.url.match(/^[a-z]+:\/\/[^/?#]*/i)?.[0] ?? 'remote server';
}

/**
 * Lists what each server offers. Starting an approved server is a check that is asked for (`start`), or what a run does; a plain
 * read starts nothing, so a GET cannot make a process run.
 */
export async function serverStatuses(root: string, options: ServerStatusOptions = {}): Promise<{ servers: ServerStatus[]; findings: string[] }> {
  const { servers, findings } = await loadMcpServers(root, options.userFile);
  // The same rule as a run: a folder with no instruction files has nothing to trust, so its servers may start.
  const trusted = mcpWorkspaceTrusted(await new InstructionLoader().loadProjectInstructions(root));
  const store = options.store ?? defaultTokenStore();
  const run = options.start
    ? await startRunMcp(root, trusted, options.userFile, {
        servers,
        tokenStore: store,
        ...(options.fetchFn ? { fetch: options.fetchFn } : {}),
      })
    : null;
  try {
    const failures = new Map((run?.manager.startFailures() ?? []).map((failure) => [failure.server, failure]));
    const rows: ServerStatus[] = [];
    // Codoptic's own Google server is not in the list above, so an untrusted folder would hide it. One row says why it is off (B3).
    if (!trusted) {
      for (const builtin of await defaultBuiltins()) {
        rows.push({ name: builtin.name, scope: 'user', transport: 'stdio', target: 'Codoptic', disabled: false, state: 'untrusted_folder', tools: [], reason: GOOGLE_UNTRUSTED_REASON });
      }
    }
    for (const spec of servers) {
      const base = { name: spec.name, scope: spec.scope, transport: spec.transport, target: displayTarget(spec), disabled: spec.disabled === true, tools: [] as string[] };
      const entry = spec.transport === 'http' ? await store.read(await signInKeyFor(store, root, spec)) : undefined;
      const signedIn = entry ? Boolean(entry.tokens) : undefined;
      if (spec.disabled) {
        rows.push({ ...base, state: 'off', ...(signedIn !== undefined ? { signedIn } : {}) });
        continue;
      }
      if (!trusted) {
        rows.push({ ...base, state: 'untrusted_folder', reason: 'Trust this folder first. Its servers do not start until it is trusted.', ...(signedIn !== undefined ? { signedIn } : {}) });
        continue;
      }
      if (!(await isMcpServerApproved(root, spec.name, mcpServerFingerprint(spec), spec.scope))) {
        rows.push({ ...base, state: 'needs_approval', reason: 'It does not run until you approve it.', approval: { card: redactSecretText(serverConfigCard(spec)), fingerprint: mcpServerFingerprint(spec) }, ...(signedIn !== undefined ? { signedIn } : {}) });
        continue;
      }
      if (!run && !entry?.askedScope) {
        rows.push({ ...base, state: 'not_checked', reason: 'Not checked yet. A run starts it when it needs it.', ...(signedIn !== undefined ? { signedIn } : {}) });
        continue;
      }
      const failure = failures.get(spec.name);
      if (entry?.askedScope) {
        rows.push({ ...base, state: 'needs_sign_in', reason: `Sign in again to allow the scope ${entry.askedScope}.`, signedIn, tools: run?.manager.toolNamesOf(spec.name) ?? [], toolDetails: run?.manager.toolDetailsOf(spec.name) ?? [] });
      } else if (failure?.code === 'mcp_sign_in_required') {
        rows.push({ ...base, state: 'needs_sign_in', reason: 'Sign in to use this server.', signedIn });
      } else if (failure) {
        rows.push({ ...base, state: 'failed', reason: failure.reason, ...(signedIn !== undefined ? { signedIn } : {}) });
      } else {
        rows.push({ ...base, state: 'connected', tools: run?.manager.toolNamesOf(spec.name) ?? [], toolDetails: run?.manager.toolDetailsOf(spec.name) ?? [], ...(signedIn !== undefined ? { signedIn } : {}) });
      }
    }
    return { servers: rows, findings };
  } finally {
    await run?.manager.close();
  }
}
