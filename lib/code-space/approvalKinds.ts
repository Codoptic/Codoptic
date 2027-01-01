/**
 * Which approval cards hold a run. Kept free of server imports so the headless CLI and the bench client can use it.
 *
 * Trust questions (a folder's instruction files, its command hooks) are asked through the approval card, but the run
 * does not wait for them: it continues with those files shown as data, and an approval applies to the next run. A
 * client that cannot answer approvals must not stop for one of these.
 */
export const TRUST_TOOL = 'trust_workspace';
/** The trust question for a repository's command hooks (audit H-01). */
export const HOOK_TRUST_TOOL = 'trust_hooks';

/** True for the trust questions: they do not hold the run, and the approve and reject routes answer them without running a tool. */
export function isTrustPrompt(name: string): boolean {
  return name === TRUST_TOOL || name === HOOK_TRUST_TOOL;
}

/** The question for a repository's MCP server. Raised before any start, and the run goes on without that server. */
export const MCP_APPROVAL_TOOL = 'approve_mcp_server';

/**
 * Sent as the refusal of an approval in a headless run (codoptic exec). It says why, and what to do instead. The harness knows these
 * words, so the agent is not told that the person said no: its final reply blamed "the user" for a step nobody had seen.
 */
export const DECLINED_REASON = 'This is a headless run (codoptic exec), and nobody is here to approve it. Do not retry this step. Find another way to do the job, or say in your final reply what was not done.';

/** The card's question for Codoptic's own Google tools that send or delete something, in plain words (V5_E point 3). */
export function plainQuestionFor(name: string): string | undefined {
  const plain: Record<string, string> = {
    'mcp__codoptic-google__gmail_send': 'Send this email from Gmail?',
    'mcp__codoptic-google__gcal_delete': 'Delete this calendar event?',
  };
  return plain[name];
}

/** The questions about a folder, in words: what the card asks, and what its button says. Null for a step of a run. */
export function folderQuestion(name: string): { title: string; go: string } | null {
  if (name === TRUST_TOOL) return { title: 'Trust these instruction files?', go: 'Trust' };
  if (name === HOOK_TRUST_TOOL) return { title: 'Trust these command hooks?', go: 'Trust' };
  if (name === MCP_APPROVAL_TOOL) return { title: 'Use this tool server?', go: 'Allow' };
  return null;
}

/** What a skipped, untrusted repository item is called in a headless run's output. */
export function untrustedKind(tool: string): 'instructions' | 'hooks' | 'mcp_server' | null {
  if (tool === TRUST_TOOL) return 'instructions';
  if (tool === HOOK_TRUST_TOOL) return 'hooks';
  if (tool === MCP_APPROVAL_TOOL) return 'mcp_server';
  return null;
}

/**
 * True when a run is waiting for this approval to continue. Trust questions and MCP server questions do not hold it, and
 * a notice that names no call has nothing to approve (a propose-only edit): none of them is a reason for a client that
 * cannot answer to stop. Pass the call id when the event has one; an event with an empty id holds nothing.
 */
export function approvalHoldsRun(tool: string, toolCallId?: string): boolean {
  if (untrustedKind(tool)) return false;
  return toolCallId === undefined ? true : toolCallId.length > 0;
}

/**
 * True for the approvals that are answered in Codoptic and never from a terminal or editor (V4 point 2): a folder's trust
 * questions and an MCP server's approval. The server refuses a terminal's approval of them, so a client shows decline only.
 */
export function answeredInCodoptic(name: string): boolean {
  return isTrustPrompt(name) || name === MCP_APPROVAL_TOOL;
}
