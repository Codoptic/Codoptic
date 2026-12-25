/** Reads and changes scheduled runs. Each call answers with the server's record, or the words to show when it failed. */
import { fetchWithTimeout } from '@/lib/code-space/client/fetchWithTimeout';
import type { ScheduleView } from '@/lib/code-space/runtime/schedules/store';
import type { Timing } from '@/lib/code-space/runtime/schedules/timing';

export type ScheduleOutcome<T> = { ok: true; value: T } | { ok: false; error: string };

export interface ScheduleBody {
  projectRoot?: string;
  projectName?: string;
  name: string;
  prompt: string;
  mode: 'ask' | 'plan' | 'code';
  autonomy: string;
  providerId?: string;
  model: string;
  timing: Timing;
  onlyWhenChanged: boolean;
  catchUp: boolean;
  goal?: { condition: string } | null;
}

async function call<T>(url: string, init: RequestInit = {}): Promise<ScheduleOutcome<T>> {
  try {
    const response = await fetchWithTimeout(url, { timeoutMs: 20_000, ...init });
    const data = (await response.json().catch(() => null)) as (T & { error?: unknown }) | null;
    if (!response.ok || data === null) {
      return { ok: false, error: data && typeof data.error === 'string' ? data.error : `The server answered ${response.status}.` };
    }
    return { ok: true, value: data };
  } catch {
    return { ok: false, error: 'The server could not be reached. Check that Codoptic is still running.' };
  }
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const readSchedules = async () => {
  const read = await call<{ schedules: ScheduleView[] }>('/api/code-space/schedules');
  return read.ok ? { ok: true as const, value: read.value.schedules } : read;
};
export const createSchedule = (body: ScheduleBody) => call<{ schedule: ScheduleView }>('/api/code-space/schedules', json('POST', body));
export const updateSchedule = (id: string, body: Partial<ScheduleBody> & { enabled?: boolean }) =>
  call<{ schedule: ScheduleView }>(`/api/code-space/schedules/${encodeURIComponent(id)}`, json('PATCH', body));
export const deleteSchedule = (id: string) => call<{ ok: true }>(`/api/code-space/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const runScheduleNow = (id: string) => call<{ ok: true }>(`/api/code-space/schedules/${encodeURIComponent(id)}/run`, { method: 'POST' });
