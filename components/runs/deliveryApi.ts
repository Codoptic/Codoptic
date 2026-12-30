/** Reads and changes "Start work from issues". Each call answers with the server's record, or the words to show when it failed. */
import { fetchWithTimeout } from '@/lib/code-space/client/fetchWithTimeout';
import type { DeliveryLine } from '@/lib/code-space/runtime/delivery/view';
import type { DeliverySettings } from '@/lib/code-space/runtime/delivery/settings';
import type { GithubStatus } from '@/lib/code-space/runtime/delivery/ghStatus';

export type DeliveryOutcome<T> = { ok: true; value: T } | { ok: false; error: string };

export interface DeliveryProjectView {
  projectRoot: string;
  projectName: string;
  settings: DeliverySettings;
  lines: DeliveryLine[];
}

async function call<T>(url: string, init: RequestInit = {}): Promise<DeliveryOutcome<T>> {
  try {
    const response = await fetchWithTimeout(url, { timeoutMs: 20_000, ...init });
    const data = (await response.json().catch(() => null)) as (T & { error?: unknown }) | null;
    if (!response.ok || data === null) {
      return { ok: false, error: data && typeof data.error === 'string' ? data.error : `The server answered ${response.status}.` };
    }
    return { ok: true, value: data };
  } catch {
    return { ok: false, error: 'Could not reach Codoptic on this Mac. Check that it is running.' };
  }
}

export interface DeliveryView {
  projects: DeliveryProjectView[];
  /** Whether the GitHub CLI can be used. Checked before anything is switched on. */
  github: GithubStatus;
}

export async function readDelivery(): Promise<DeliveryOutcome<DeliveryView>> {
  return call<DeliveryView>('/api/code-space/delivery');
}

export async function saveDelivery(projectRoot: string, projectName: string, patch: Partial<DeliverySettings>): Promise<DeliveryOutcome<{ settings: DeliverySettings }>> {
  return call('/api/code-space/delivery', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectRoot, projectName, ...patch }) });
}

/** Says yes to open a ready pull request, as a review or a draft. */
export async function openDelivery(projectRoot: string, key: string, mode: 'review' | 'draft'): Promise<DeliveryOutcome<{ line: DeliveryLine }>> {
  return call('/api/code-space/delivery/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectRoot, key, mode }) });
}

/** Starts the fix for a break that someone else's commit caused (one press; a second is refused). */
export async function startFixDelivery(projectRoot: string, key: string): Promise<DeliveryOutcome<{ started: { runKey: string } }>> {
  return call('/api/code-space/delivery/repair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectRoot, key }) });
}
