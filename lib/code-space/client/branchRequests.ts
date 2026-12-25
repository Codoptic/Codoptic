import { fetchWithTimeout } from './fetchWithTimeout';

export interface BranchChoice {
  name: string;
  current: boolean;
  remote?: string;
  elsewhere?: string;
}

export type BranchesOutcome = { ok: true; branches: BranchChoice[] | null } | { ok: false; error: string };

async function ask(body: Record<string, unknown>): Promise<BranchesOutcome> {
  try {
    const response = await fetchWithTimeout('/api/code-space/branches', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), timeoutMs: 70_000 });
    const data = (await response.json().catch(() => null)) as { branches?: BranchChoice[] | null; error?: string } | null;
    if (!response.ok || !data) return { ok: false, error: data?.error ?? 'The branches could not be read.' };
    return { ok: true, branches: data.branches ?? null };
  } catch {
    return { ok: false, error: 'Codoptic could not be reached. Check that it is still running.' };
  }
}

export const fetchBranches = (rootPath: string) => ask({ rootPath });
export const switchToBranch = (rootPath: string, switchTo: string, create = false) => ask({ rootPath, switchTo, create });
