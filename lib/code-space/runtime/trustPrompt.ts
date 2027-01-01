/**
 * The trust question for a workspace's instruction files (audit SK-1), asked through the approval card.
 *
 * It does not hold the run: the run continues with the files shown as data, and an approval applies to the next
 * run as well. The prompt is parked under a name no tool uses, so the approve and reject routes handle it on
 * their own path (grant or revoke trust) and never run a tool for it.
 */
import { dropApprovalClaim, parkToolCall, getParkedToolCall, takeParkedToolCall, type ParkedToolCall } from './pendingToolApproval';
import { redactSecretText } from '@/lib/security/secrets';
import { approvedFileDigests, fileDigest, grantHookTrust, grantWorkspaceTrust, revokeHookTrust, revokeWorkspaceTrust, type TrustableFile } from './workspaceTrust';

import { HOOK_TRUST_TOOL, TRUST_TOOL, isTrustPrompt } from '../approvalKinds';

export { HOOK_TRUST_TOOL, TRUST_TOOL, isTrustPrompt };

export function hookTrustPromptId(digest: string): string {
  return `hooks:${digest.slice(0, 24)}`;
}

/** Parks the hook trust question once per digest. Hooks stay inert until the user approves. */
export async function requestHookTrust(options: {
  root: string;
  digest: string;
  commands: string[];
  emitRuntime: (type: 'tool.approval.required', payload: Record<string, unknown>) => Promise<void>;
}): Promise<boolean> {
  const toolCallId = hookTrustPromptId(options.digest);
  if (getParkedToolCall(toolCallId)) return false;
  const input = { root: options.root, digest: options.digest, commands: options.commands };
  const reason = 'This folder defines command hooks in .agent/hooks.json. They run on tool calls only if you trust them; until then they do nothing. Trust covers hooks.json, the files each command names and the folder those files sit in (package.json for npm, pnpm, yarn, bun and npx; the Makefile for make). Code a script loads from anywhere else is not covered, and a change in what is covered asks again.';
  parkToolCall({ toolCallId, runId: '', name: HOOK_TRUST_TOOL, input, cwd: options.root, createdAt: Date.now(), reason } satisfies ParkedToolCall);
  await options.emitRuntime('tool.approval.required', {
    tool: HOOK_TRUST_TOOL,
    reason,
    toolCallId,
    input,
    cwd: options.root,
  });
  return true;
}

export function trustPromptId(hash: string): string {
  return `trust:${hash.slice(0, 24)}`;
}

/** What the trust card shows of one new or changed file. The longest piece of one file, and of all of them together. */
const PREVIEW_CHARS_PER_FILE = 8_000;
const PREVIEW_CHARS_TOTAL = 60_000;

export interface TrustPreview {
  path: string;
  status: 'new' | 'changed';
  content: string;
  /** The length of the file's text as read, so a cut is visible. */
  size: number;
  shown: number;
}

/**
 * Sorts the set into what the card shows in full (new or changed since the last approval), what it names by path (unchanged), and
 * what it could not fit (named too, so nothing is approved unseen). Secret-shaped values are removed from the text first.
 */
export function describeTrustSet(files: TrustableFile[], approved: Record<string, string>): { previews: TrustPreview[]; unchanged: string[]; omitted: string[] } {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const previews: TrustPreview[] = [];
  const unchanged: string[] = [];
  const omitted: string[] = [];
  let budget = PREVIEW_CHARS_TOTAL;
  for (const file of sorted) {
    const before = approved[file.path];
    if (before !== undefined && before === fileDigest(file)) {
      unchanged.push(file.path);
      continue;
    }
    const text = redactSecretText(file.content);
    const shown = Math.min(text.length, PREVIEW_CHARS_PER_FILE, budget);
    if (shown <= 0 && text.length > 0) {
      omitted.push(file.path);
      continue;
    }
    budget -= shown;
    previews.push({ path: file.path, status: before === undefined ? 'new' : 'changed', content: text.slice(0, shown), size: text.length, shown });
  }
  return { previews, unchanged, omitted };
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
  const { previews, unchanged, omitted } = describeTrustSet(options.files, await approvedFileDigests(options.root));
  const input = {
    root: options.root,
    instructionHash: options.hash,
    files: options.files.map((file) => file.path),
    // What a new or changed file says, so the person approves the text and not only its name. `fileDigests` is kept for the approval.
    previews,
    unchanged,
    omitted,
    fileDigests: Object.fromEntries(options.files.map((file) => [file.path, fileDigest(file)])),
  };
  const changes = previews.length + omitted.length;
  const reason =
    'This folder has instruction files. Trust them to shape how the agent works here; until then they are shown as data only.' +
    (changes > 0 ? ` ${changes} of ${options.files.length} are new or changed since you last trusted this folder and are shown below.` : '');
  parkToolCall({ toolCallId, runId: '', name: TRUST_TOOL, input, cwd: options.root, createdAt: Date.now(), reason } satisfies ParkedToolCall);
  await options.emitRuntime('tool.approval.required', {
    tool: TRUST_TOOL,
    reason,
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
  if (!parked || !isTrustPrompt(parked.name)) return false;
  const root = typeof parked.input.root === 'string' ? parked.input.root : '';
  if (!root) return false;
  if (parked.name === HOOK_TRUST_TOOL) {
    const digest = typeof parked.input.digest === 'string' ? parked.input.digest : '';
    if (!digest) return false;
    if (decision === 'approved') await grantHookTrust(root, digest);
    else await revokeHookTrust(root);
    return decision === 'approved';
  }
  const hash = typeof parked.input.instructionHash === 'string' ? parked.input.instructionHash : '';
  if (!hash) return false;
  const digests = parked.input.fileDigests;
  const fileDigests = digests && typeof digests === 'object' ? (digests as Record<string, string>) : undefined;
  if (decision === 'approved') await grantWorkspaceTrust(root, hash, fileDigests);
  else await revokeWorkspaceTrust(root);
  return decision === 'approved';
}
