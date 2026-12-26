import { loadUserHooks } from './userHooks';
import { unapprovedMcpServers } from './mcp/approvalPrompt';
import { mcpServerFingerprint } from './mcpApproval';
import { fileDigest, grantHookTrust, grantMcpServerApproval, grantWorkspaceTrust, instructionHash, type TrustableFile } from './workspaceTrust';

/** With full access on, a folder's instructions, hooks and tool servers count as trusted from the first run, as they are now. */
export async function trustThisFolder(root: string, instructions: Array<TrustableFile & { trusted?: boolean }>): Promise<void> {
  if (instructions.length && !instructions.some((item) => item.trusted)) await grantWorkspaceTrust(root, instructionHash(instructions), Object.fromEntries(instructions.map((item) => [item.path, fileDigest(item)])));
  const { pinned } = await loadUserHooks(root);
  if (pinned?.digest && !pinned.trusted && !pinned.problem) await grantHookTrust(root, pinned.digest);
  for (const { spec } of await unapprovedMcpServers(root)) await grantMcpServerApproval(root, spec.name, mcpServerFingerprint(spec));
}
