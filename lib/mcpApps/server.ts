import type { McpSession } from '@/lib/code-space/runtime/mcp/session';
import { planCardCall, type Permission } from './policy';
import { MAX_CARD_HTML_BYTES } from './constants';

/**
 * Server side of the app views: reads a card's view and runs a card's tool call, with the one decision in policy.ts.
 * Sessions come from registerCardServer, which the run's MCP manager calls when a server starts. A card never names a
 * session itself: it names a server, and only a registered one is used.
 */
const sessions = new Map<string, McpSession>();

export function registerCardServer(name: string, session: McpSession): void {
  sessions.set(name, session);
}

export function unregisterCardServer(name: string, session?: McpSession): void {
  if (!session || sessions.get(name) === session) sessions.delete(name);
}

export type ViewAnswer = { ok: true; html: string; mimeType: string } | { ok: false; code: string; reason: string };

export async function readView(server: string, uri: string): Promise<ViewAnswer> {
  const session = sessions.get(server);
  if (!session || session.state !== 'ready') return { ok: false, code: 'server_not_running', reason: 'The app is not running, so its view cannot open.' };
  try {
    const view = await session.readCardResource(uri);
    return { ok: true, html: view.html.slice(0, MAX_CARD_HTML_BYTES), mimeType: view.mimeType };
  } catch (error) {
    const code = typeof (error as { code?: unknown }).code === 'string' ? String((error as { code: string }).code) : 'view_failed';
    return { ok: false, code, reason: code === 'mcp_card_too_large' ? 'The app view is too large, so it is not shown.' : 'The app view could not be read.' };
  }
}

export type CallAnswer =
  | { ok: true; text: string; isError: boolean; card?: string }
  | { ok: false; code: 'needs_confirmation' | 'refused' | 'server_not_running' | 'call_failed'; reason: string };

/** The person's choice for a tool. Until a stored choice is wired in, every card call asks (fails closed). */
export function permissionFor(_server: string, _tool: string): Permission {
  return 'ask';
}

export async function runCardCall(input: { server: string; tool: string; args: Record<string, unknown>; confirmed: boolean; signal?: AbortSignal }): Promise<CallAnswer> {
  const session = sessions.get(input.server);
  if (!session || session.state !== 'ready') return { ok: false, code: 'server_not_running', reason: 'The app is not running.' };
  const info = session.toolInfo(input.tool);
  const decision = planCardCall({ sameServer: true, appVisible: info?.appVisible === true, permission: permissionFor(input.server, input.tool), readOnly: info?.readOnly === true });
  if (decision.plan === 'refuse') return { ok: false, code: 'refused', reason: decision.why };
  if (decision.plan === 'ask' && !input.confirmed) return { ok: false, code: 'needs_confirmation', reason: decision.why };
  try {
    const outcome = await session.callTool(input.tool, input.args, { signal: input.signal });
    return { ok: true, text: outcome.text, isError: outcome.isError, ...(outcome.card ? { card: outcome.card } : {}) };
  } catch (error) {
    return { ok: false, code: 'call_failed', reason: error instanceof Error ? error.message.slice(0, 300) : 'The call failed.' };
  }
}
