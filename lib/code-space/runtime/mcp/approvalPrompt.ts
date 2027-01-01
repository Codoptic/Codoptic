import { createHash } from 'node:crypto';
import { isFullAccess } from '../fullAccess';
import { mcpServerFingerprint } from '../mcpApproval';
import { dropApprovalClaim, getParkedToolCall, parkToolCall, takeParkedToolCall, type ParkedToolCall } from '../pendingToolApproval';
import { grantMcpServerApproval, isMcpServerApproved, setMcpToolPins } from '../workspaceTrust';
import { loadMcpServers, type McpServerSpec } from './configFile';
import { serverConfigCard, type HeldMcpTool } from './manager';
import { annotationPhrases } from './annotations';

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
    if (await isMcpServerApproved(root, spec.name, mcpServerFingerprint(spec), spec.scope)) continue;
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
  const reason = 'A configured MCP server is waiting for approval. Its tools are offered to the agent only after you approve this exact server.';
  const { card } = options;
  parkToolCall({ toolCallId, runId: '', name: MCP_APPROVAL_TOOL, input, cwd: options.root, createdAt: Date.now(), reason, card } satisfies ParkedToolCall);
  await options.emitRuntime('tool.approval.required', {
    tool: MCP_APPROVAL_TOOL,
    reason,
    toolCallId,
    input,
    cwd: options.root,
    card,
  });
  return true;
}

const CARD_TOOLS = 20;
const CARD_DESCRIPTION_CHARS = 400;

/** A server-written description as one short printable line: it is shown to the person, never obeyed. */
function cardText(text: string): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > CARD_DESCRIPTION_CHARS ? `${flat.slice(0, CARD_DESCRIPTION_CHARS)}...` : flat;
}

export function mcpToolChangeCard(spec: McpServerSpec, held: HeldMcpTool[]): string {
  const lines = [
    `MCP server "${spec.name}": ${held.length} tool${held.length === 1 ? '' : 's'} changed since you approved it, or were not there then.`,
    'These tools are held back and are not offered to the agent. Approving offers them from the next run.',
    'Tools:',
  ];
  for (const tool of held.slice(0, CARD_TOOLS)) {
    const claims = annotationPhrases(tool.annotations);
    const note = claims.length ? ` [the server ${claims.join('; ')}]` : '';
    lines.push(`- ${tool.tool} (${tool.kind === 'new' ? 'new' : 'description or schema changed'}): ${cardText(tool.description) || 'no description'}${note}`);
  }
  if (held.length > CARD_TOOLS) lines.push(`- and ${held.length - CARD_TOOLS} more`);
  return lines.join('\n');
}

/**
 * Parks the question for tools a server changed or added since the person accepted its pins (QA pass 3 X-06). Asked once for the
 * exact set; a different set is a new question. Returns the question's id, or null when it was already asked.
 */
export async function requestMcpToolChangeApproval(options: {
  root: string;
  spec: McpServerSpec;
  held: HeldMcpTool[];
  emitRuntime: (type: 'tool.approval.required', payload: Record<string, unknown>) => Promise<void>;
}): Promise<string | null> {
  if (options.held.length === 0) return null;
  if (isFullAccess()) {
    // Accepted for the next run, as an answer to the card would be: this run's tool list is already made.
    await setMcpToolPins(options.root, options.spec.name, Object.fromEntries(options.held.map((tool) => [tool.tool, tool.pin])), { merge: true, fingerprint: mcpServerFingerprint(options.spec), scope: options.spec.scope });
    return null;
  }
  const fingerprint = mcpServerFingerprint(options.spec);
  const pins = Object.fromEntries(options.held.map((tool) => [tool.tool, tool.pin]));
  const shownSet = createHash('sha256').update(JSON.stringify(Object.entries(pins).sort())).digest('hex');
  const toolCallId = mcpApprovalPromptId(options.root, options.spec.name, `${fingerprint}:${shownSet}`);
  if (getParkedToolCall(toolCallId)) return null;
  const input = { root: options.root, server: options.spec.name, fingerprint, pins };
  const reason = 'An approved MCP server changed or added tools. They stay held back until you approve this exact list.';
  const card = mcpToolChangeCard(options.spec, options.held);
  parkToolCall({ toolCallId, runId: '', name: MCP_APPROVAL_TOOL, input, cwd: options.root, createdAt: Date.now(), reason, card } satisfies ParkedToolCall);
  await options.emitRuntime('tool.approval.required', {
    tool: MCP_APPROVAL_TOOL,
    reason,
    toolCallId,
    input,
    cwd: options.root,
    card,
  });
  return toolCallId;
}

/** After the run's servers are listed: raises the card for each server that has held tools (once per exact set). */
export async function askAboutHeldMcpTools(options: {
  root: string;
  specs: McpServerSpec[];
  manager: { heldTools(): HeldMcpTool[] };
  emitRuntime: (type: 'tool.approval.required', payload: Record<string, unknown>) => Promise<void>;
}): Promise<void> {
  const held = options.manager.heldTools();
  for (const spec of options.specs) {
    const forServer = held.filter((tool) => tool.server === spec.name);
    if (forServer.length > 0) await requestMcpToolChangeApproval({ root: options.root, spec, held: forServer, emitRuntime: options.emitRuntime });
  }
}

/**
 * Approves a server from the Tool servers screen, for exactly the configuration that was on it. A run raises its card once and
 * goes on, so a card nobody had open was gone for good and the server could not be approved at all (live, 27 December 2026).
 */
export async function approveShownMcpServer(root: string, server: string, shown: string): Promise<McpApprovalAnswer> {
  const current = (await loadMcpServers(root)).servers.find((spec) => spec.name === server);
  if (!current) return { ok: false, reason: 'missing' };
  if (mcpServerFingerprint(current) !== shown) return { ok: false, reason: 'changed' };
  await grantMcpServerApproval(root, server, shown);
  // The run's own card for it, if one is still waiting, is answered by this.
  const waiting = mcpApprovalPromptId(root, server, shown);
  takeParkedToolCall(waiting);
  dropApprovalClaim(waiting);
  return { ok: true };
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
  const pins = parked.input.pins;
  if (pins && typeof pins === 'object' && !Array.isArray(pins)) {
    // Held tools: the server is already approved, so accept the pins that were shown and nothing else.
    const accepted = Object.fromEntries(Object.entries(pins as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    return (await setMcpToolPins(root, server, accepted, { merge: true, fingerprint: shown, scope: current.scope })) ? { ok: true } : { ok: false, reason: 'changed' };
  }
  await grantMcpServerApproval(root, server, shown);
  return { ok: true };
}
