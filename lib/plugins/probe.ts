import os from 'node:os';
import { McpError } from '../code-space/runtime/mcp/errors';
import { expandServerSpec, type McpServerSpec } from '../code-space/runtime/mcp/configFile';
import { LoopbackOAuthProvider, issuerIdentity, type TokenStore } from '../code-space/runtime/mcp/oauth';
import { resolveSecretHeaders } from '../code-space/runtime/mcp/secretRefs';
import { McpSession, type DiscoveredTool } from '../code-space/runtime/mcp/session';
import { createPinnedFetch } from '../code-space/runtime/mcp/ssrf';
import { signInKeyOf } from '../code-space/runtime/mcp/signInKey';
import { redactSecretText } from '@/lib/security/secrets';
import type { FetchLike } from '@modelcontextprotocol/client';

/**
 * Lists one app's tools, once, the way a run does: the same session, sign-in and secret handling. Nothing is kept by this file. A
 * stdio app's program starts here and only here (on Connect, Check or Reconnect), in the person's home folder, never in a project.
 */
const RUN_REDIRECT = new URL('http://127.0.0.1/callback');

export type ListResult =
  | { ok: true; tools: DiscoveredTool[]; rejected: number }
  | { ok: false; signIn: boolean; reason: string };

export interface ListOptions {
  store: TokenStore;
  fetch?: FetchLike;
}

/** One plain line of why an app did not answer. Secret values are removed, and the text is kept short. */
export function reasonOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return redactSecretText(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) || 'the app did not answer';
}

export interface SessionOptions {
  store: TokenStore;
  /** The network for this app. A caller picks it: the Plugins page and Tic each keep their own rules for loopback. */
  fetch: FetchLike;
}

/**
 * A session for one listed app, signed in the way a run signs in: the person's key for that app (signInKeyOf), the secret headers it
 * refers to, and their own client id when they gave one. A stdio app starts in the person's home folder, with the environment a run gets.
 * Throws when the app cannot be reached at all (a secret that is missing, or an unusable program); nothing is started by this.
 */
export async function sessionFor(spec: McpServerSpec, options: SessionOptions): Promise<McpSession> {
  if (spec.transport === 'http') {
    const filled = await resolveSecretHeaders(spec.headers, options.store);
    if (!filled.ok) throw new Error(filled.reason);
    const key = await signInKeyOf(options.store, spec);
    return new McpSession({ ...spec, headers: filled.headers }, {
      fetch: options.fetch,
      authProvider: new LoopbackOAuthProvider(options.store, key, RUN_REDIRECT, undefined, {
        clientId: spec.oauth?.clientId,
        scope: spec.oauth?.scope,
        issuerOf: issuerIdentity(spec.url, options.fetch),
      }),
    });
  }
  const expanded = expandServerSpec(spec, process.env);
  if (!expanded.ok) throw new Error(expanded.reason);
  return new McpSession(expanded.spec, { cwd: os.homedir() });
}

export async function listApp(spec: McpServerSpec, options: ListOptions): Promise<ListResult> {
  let session: McpSession;
  try {
    session = await sessionFor(spec, {
      store: options.store,
      fetch: options.fetch ?? createPinnedFetch({ loopback: spec.scope === 'user' }),
    });
  } catch (error) {
    return { ok: false, signIn: false, reason: reasonOf(error) };
  }
  try {
    await session.start();
    const { tools, rejected } = await session.listTools();
    return { ok: true, tools, rejected: rejected.length };
  } catch (error) {
    return { ok: false, signIn: error instanceof McpError && error.code === 'mcp_sign_in_required', reason: reasonOf(error) };
  } finally {
    await session.close().catch(() => undefined);
  }
}
