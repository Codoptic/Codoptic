/**
 * Trusting a folder's instruction files from the comparison panel (V1-E7 point 2). The same trust the run's approval card gives,
 * with the same text shown first: the files are listed with what they say (describeTrustSet), and a press trusts exactly the set
 * the person saw, identified by its hash. A set that changed since it was shown is refused, so nothing is trusted unseen.
 */
import { InstructionLoader } from './instructionLoader';
import { describeTrustSet, type TrustPreview } from './trustPrompt';
import { approvedFileDigests, fileDigest, grantWorkspaceTrust, instructionHash } from './workspaceTrust';

export interface FolderTrustView {
  trusted: boolean;
  /** Identifies the set shown. A trust press sends it back, and it must still match. */
  instructionHash: string;
  files: number;
  previews: TrustPreview[];
  unchanged: string[];
  omitted: string[];
}

export async function folderTrustView(root: string): Promise<FolderTrustView> {
  const loaded = await new InstructionLoader().loadProjectInstructions(root);
  const { previews, unchanged, omitted } = describeTrustSet(loaded, await approvedFileDigests(root));
  return {
    trusted: loaded.length > 0 && loaded.some((item) => item.trusted === true),
    instructionHash: instructionHash(loaded),
    files: loaded.length,
    previews,
    unchanged,
    omitted,
  };
}

/** Trusts the folder's instruction files as they are now, if they are still the set identified by `hash`. */
export async function grantFolderTrust(root: string, hash: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const loaded = await new InstructionLoader().loadProjectInstructions(root);
  if (!loaded.length) return { ok: false, reason: 'This folder has no instruction files to trust.' };
  if (instructionHash(loaded) !== hash) return { ok: false, reason: 'The instruction files changed since you looked at them. Look again before you trust them.' };
  await grantWorkspaceTrust(root, hash, Object.fromEntries(loaded.map((item) => [item.path, fileDigest(item)])));
  return { ok: true };
}
