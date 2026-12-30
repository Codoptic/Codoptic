import os from 'node:os';
import { McpError } from '../code-space/runtime/mcp/errors';
import type { McpServerSpec } from '../code-space/runtime/mcp/configFile';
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

export async function listApp(spec: McpServerSpec, options: ListOptions): Promise<ListResult> {
  let session: McpSession;
  try {
    if (spec.transport === 'http') {
      const filled = await resolveSecretHeaders(spec.headers, options.store);
      if (!filled.ok) return { ok: false, signIn: false, reason: filled.reason };
      const key = await signInKeyOf(options.store, spec);
      session = new McpSession({ ...spec, headers: filled.headers }, {
        fetch: options.fetch ?? createPinnedFetch({ loopback: spec.scope === 'user' }),
        authProvider: new LoopbackOAuthProvider(options.store, key, RUN_REDIRECT, undefined, {
          clientId: spec.oauth?.clientId,
          scope: spec.oauth?.scope,
          issuerOf: issuerIdentity(spec.url, options.fetch),
        }),
      });
    } else {
      session = new McpSession(spec, { cwd: os.homedir() });
    }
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
