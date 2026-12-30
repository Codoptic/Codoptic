import path from 'node:path';
import { InstructionLoader } from '../instructionLoader';
import { fileDigest, grantWorkspaceTrust, instructionHash, type TrustableFile } from '../workspaceTrust';

/**
 * Saving a workflow the person agreed to writes one file into the project's trust unit. Trust is recorded against the set of
 * files approved, so that file alone would make the project ask again. When the project was trusted just before the save, and
 * the only change is the file Codoptic wrote, trust is recorded again for the new set. Any other change (another instruction
 * file edited or removed, or anything else in the set) leaves trust as it was, so the project asks.
 */

type Loaded = TrustableFile & { trusted?: boolean };

function digestOf(item: TrustableFile): string {
  return item.fullDigest ?? item.content;
}

export async function writeWorkflowKeepingTrust<T extends { ok: boolean; path?: string }>(root: string, write: () => Promise<T>): Promise<T> {
  const loader = new InstructionLoader();
  const before = (await loader.loadProjectInstructions(root)) as Loaded[];
  const wasTrusted = before.length > 0 && before.every((item) => item.trusted === true);
  const result = await write();
  if (!result.ok || !wasTrusted || !result.path) return result;

  const after = (await loader.loadProjectInstructions(root)) as Loaded[];
  const beforeDigests = new Map(before.map((item) => [path.resolve(root, item.path), digestOf(item)]));
  const afterDigests = new Map(after.map((item) => [path.resolve(root, item.path), digestOf(item)]));
  const written = path.resolve(result.path);
  const removed = [...beforeDigests.keys()].filter((key) => !afterDigests.has(key));
  const changed = [...afterDigests.keys()].filter((key) => (beforeDigests.has(key) ? beforeDigests.get(key) !== afterDigests.get(key) : true));
  // Only the new workflow file may differ. Anything else asks again.
  if (removed.length > 0 || changed.some((key) => key !== written) || !changed.includes(written)) return result;

  await grantWorkspaceTrust(root, instructionHash(after), Object.fromEntries(after.map((item) => [item.path, fileDigest(item)])));
  return result;
}
