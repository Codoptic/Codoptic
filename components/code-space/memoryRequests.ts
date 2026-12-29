import type { CodeSpaceUndo } from '@/lib/code-space/core';

type Answer<T> = { ok: true; value: T } | { ok: false; error: string };

async function post<T>(url: string, body: Record<string, unknown>, fallback: string): Promise<Answer<T>> {
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = (await response.json().catch(() => ({}))) as T & { error?: unknown };
    if (!response.ok) return { ok: false, error: typeof json.error === 'string' ? json.error : fallback };
    return { ok: true, value: json };
  } catch {
    return { ok: false, error: `${fallback} Check that Codoptic is still running.` };
  }
}

/** Forgets one project memory. The Undo it returns works for a short while. */
export async function forgetProjectMemory(rootPath: string, path: string): Promise<Answer<{ undo: CodeSpaceUndo }>> {
  return post('/api/code-space/memories', { op: 'forget', rootPath, path }, 'The memory was not forgotten.');
}

/** Takes back one memory change in the project it was made in. Returns the reason it could not, or null when it was undone. */
export async function undoProjectMemoryChange(rootPath: string, token: string): Promise<string | null> {
  const answer = await post<{ ok?: boolean }>('/api/code-space/memories/undo', { rootPath, token }, 'It could not be undone.');
  return answer.ok ? null : answer.error;
}
