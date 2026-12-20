import { createHash } from 'node:crypto';
import { mcpServerFingerprint } from '../mcpApproval';
import { dropApprovalClaim, getParkedToolCall, parkToolCall, takeParkedToolCall, type ParkedToolCall } from '../pendingToolApproval';
import { grantMcpServerApproval, isMcpServerApproved } from '../workspaceTrust';
import { loadMcpServers, type McpServerSpec } from './configFile';
import { serverConfigCard } from './manager';

/**
 * The approval question for one remote or local MCP server (MCP audit F24). It is parked under a name no tool uses,
 * so only the approve and reject routes answer it. Nothing here runs a server: the question is raised before any start.
 * An approval binds to the fingerprint the user saw. If the configuration changes before the answer, the approval
 * is refused and the question must be asked again.
 */

export { MCP_APPROVAL_TOOL } from '../../approvalKinds';
import { MCP_APPROVAL_TOOL } from '../../approvalKinds';

export function isMcpApprovalPrompt(name: string): boolean {
  return name === MCP_APPROVAL_TOOL;
}

export function mcpApprovalPromptId(root: string, server: string, fingerprint: string): string {
  return `mcp:${createHash('sha256').update(JSON.stringify([root, server, fingerprint])).digest('hex').slice(0, 24)}`;
}

/** Servers in the project's and the user's configuration that are not approved yet, each with its configuration card. */
export async function unapprovedMcpServers(root: string): Promise<Array<{ spec: McpServerSpec; card: string }>> {
  const { servers } = await loadMcpServers(root);
  const pending: Array<{ spec: McpServerSpec; card: string }> = [];
  for (const spec of servers) {
    if (await isMcpServerApproved(root, spec.name, mcpServerFingerprint(spec))) continue;
    pending.push({ spec, card: serverConfigCard(spec) });
  }
  return pending;
}

/** Parks the question once per exact configuration. Returns true when a new question was raised. */
export async function requestMcpServerApproval(options: {
  root: string;
  spec: McpServerSpec;
  card: string;
  emitRuntime: (type: 'tool.approval.required', payload: Record<string, unknown>) => Promise<void>;
}): Promise<boolean> {
  const fingerprint = mcpServerFingerprint(options.spec);
  const toolCallId = mcpApprovalPromptId(options.root, options.spec.name, fingerprint);
  if (getParkedToolCall(toolCallId)) return false;
  const input = { root: options.root, server: options.spec.name, fingerprint };
  parkToolCall({ toolCallId, runId: '', name: MCP_APPROVAL_TOOL, input, cwd: options.root, createdAt: Date.now() } satisfies ParkedToolCall);
  await options.emitRuntime('tool.approval.required', {
    tool: MCP_APPROVAL_TOOL,
    reason: 'A configured MCP server is waiting for approval. Its tools are offered to the agent only after you approve this exact server.',
    toolCallId,
    input,
    cwd: options.root,
    card: options.card,
  });
  return true;
}

export type McpApprovalAnswer = { ok: true } | { ok: false; reason: 'not_waiting' | 'missing' | 'changed' | 'rejected' };

/** Applies the answer. Approval re-reads the configuration and grants only if it still matches what was shown. */
export async function answerMcpServerApproval(toolCallId: string, decision: 'approved' | 'rejected'): Promise<McpApprovalAnswer> {
  const parked = takeParkedToolCall(toolCallId);
  dropApprovalClaim(toolCallId);
  if (!parked || !isMcpApprovalPrompt(parked.name)) return { ok: false, reason: 'not_waiting' };
  const root = typeof parked.input.root === 'string' ? parked.input.root : '';
  const server = typeof parked.input.server === 'string' ? parked.input.server : '';
  const shown = typeof parked.input.fingerprint === 'string' ? parked.input.fingerprint : '';
  if (!root || !server || !shown) return { ok: false, reason: 'not_waiting' };
  if (decision === 'rejected') return { ok: false, reason: 'rejected' };
  const current = (await loadMcpServers(root)).servers.find((spec) => spec.name === server);
  if (!current) return { ok: false, reason: 'missing' };
  if (mcpServerFingerprint(current) !== shown) return { ok: false, reason: 'changed' };
  await grantMcpServerApproval(root, server, shown);
  return { ok: true };
}
