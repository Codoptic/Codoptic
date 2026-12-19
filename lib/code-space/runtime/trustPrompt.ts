/**
 * The trust question for a workspace's instruction files (audit SK-1), asked through the approval card.
 *
 * It does not hold the run: the run continues with the files shown as data, and an approval applies to the next
 * run as well. The prompt is parked under a name no tool uses, so the approve and reject routes handle it on
 * their own path (grant or revoke trust) and never run a tool for it.
 */
import { dropApprovalClaim, parkToolCall, getParkedToolCall, takeParkedToolCall, type ParkedToolCall } from './pendingToolApproval';
import { grantWorkspaceTrust, revokeWorkspaceTrust, type TrustableFile } from './workspaceTrust';

export const TRUST_TOOL = 'trust_workspace';

export function trustPromptId(hash: string): string {
  return `trust:${hash.slice(0, 24)}`;
}

/** Parks the question once per instruction set. Returns true when a new question was raised. */
export async function requestWorkspaceTrust(options: {
  root: string;
  hash: string;
  files: TrustableFile[];
  emitRuntime: (type: 'tool.approval.required', payload: Record<string, unknown>) => Promise<void>;
}): Promise<boolean> {
  const toolCallId = trustPromptId(options.hash);
  if (getParkedToolCall(toolCallId)) return false;
  const input = {
    root: options.root,
    instructionHash: options.hash,
    files: options.files.map((file) => file.path),
  };
  parkToolCall({ toolCallId, runId: '', name: TRUST_TOOL, input, cwd: options.root, createdAt: Date.now() } satisfies ParkedToolCall);
  await options.emitRuntime('tool.approval.required', {
    tool: TRUST_TOOL,
    reason: 'This folder has instruction files. Trust them to shape how the agent works here; until then they are shown as data only.',
    toolCallId,
    input,
    cwd: options.root,
  });
  return true;
}

/** Applies the user's answer to a trust prompt. The prompt is removed whatever the answer. */
export async function answerWorkspaceTrust(toolCallId: string, decision: 'approved' | 'rejected'): Promise<boolean> {
  const parked = takeParkedToolCall(toolCallId);
  dropApprovalClaim(toolCallId);
  if (!parked || parked.name !== TRUST_TOOL) return false;
  const root = typeof parked.input.root === 'string' ? parked.input.root : '';
  const hash = typeof parked.input.instructionHash === 'string' ? parked.input.instructionHash : '';
  if (!root || !hash) return false;
  if (decision === 'approved') await grantWorkspaceTrust(root, hash);
  else await revokeWorkspaceTrust(root);
  return decision === 'approved';
}
