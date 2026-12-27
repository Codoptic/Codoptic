'use client';

/** The phone's calls for a project's files. Shapes match the routes; the server checks every path again. */

export interface Entry { name: string; path: string; type: 'dir' | 'file'; size: number; modifiedAt: number }

export type View =
  | { kind: 'text'; path: string; content: string; hash: string; size: number; modifiedAt: number }
  | { kind: 'image'; path: string; contentType: string; size: number; data: string }
  | { kind: 'binary'; path: string; contentType: string; size: number };

export type Outcome =
  | { ok: true; said: string; undoId?: string; hash?: string }
  | { ok: false; code: string; said: string; currentHash?: string | null };

/** A message a person can read, for a call that did not get an answer. */
export class FilesProblem extends Error {}

const requestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
const base = (projectId: string) => `/api/phone/projects/${encodeURIComponent(projectId)}`;

async function read<T>(url: string): Promise<{ status: number; body: (T & { error?: { message?: string } }) | null }> {
  const answer = await fetch(url).catch(() => null);
  if (!answer) throw new FilesProblem('No answer from your Mac. Check the connection and try again.');
  if (answer.status === 401) {
    location.reload();
    throw new FilesProblem('Unlock Codoptic to go on.');
  }
  return { status: answer.status, body: await answer.json().catch(() => null) };
}

export async function listFiles(projectId: string, folder: string): Promise<{ path: string; entries: Entry[]; leftOut: number }> {
  const { status, body } = await read<{ path: string; entries: Entry[]; leftOut: number }>(`${base(projectId)}/files?path=${encodeURIComponent(folder)}`);
  if (status !== 200 || !body || !('entries' in body)) throw new FilesProblem(body?.error?.message ?? 'The files could not be read.');
  return body;
}

export async function readFile(projectId: string, path: string): Promise<View> {
  const { status, body } = await read<View>(`${base(projectId)}/files?path=${encodeURIComponent(path)}&read=1`);
  if (status !== 200 || !body || !('kind' in body)) throw new FilesProblem(body?.error?.message ?? 'The file could not be opened.');
  return body;
}

export async function findFiles(projectId: string, search: { q: string } | { text: string }): Promise<{ files?: Array<{ path: string }>; matches?: Array<{ path: string; line: number; text: string }>; more: boolean }> {
  const query = 'q' in search ? `q=${encodeURIComponent(search.q)}` : `text=${encodeURIComponent(search.text)}`;
  const { status, body } = await read<{ files?: Array<{ path: string }>; matches?: Array<{ path: string; line: number; text: string }>; more: boolean }>(`${base(projectId)}/find?${query}`);
  if (status !== 200 || !body) throw new FilesProblem(body?.error?.message ?? 'The search could not be run.');
  return body;
}

/** Sends one change. The same name goes with each try, so the Mac makes it once even if the line drops after it arrived. */
export async function changeFiles(projectId: string, change: Record<string, unknown>): Promise<Outcome> {
  const full = { ...change, requestId: requestId() };
  for (let attempt = 0; ; attempt++) {
    try {
      const answer = await fetch(`${base(projectId)}/files`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(full) });
      if (answer.status === 401) {
        location.reload();
        return { ok: false, code: 'locked', said: 'Unlock Codoptic to go on.' };
      }
      const body = (await answer.json().catch(() => null)) as Outcome | null;
      if (body && typeof body.ok === 'boolean') return body;
      return { ok: false, code: 'failed', said: 'Your Mac did not answer. Nothing was sent.' };
    } catch {
      if (attempt >= 2) return { ok: false, code: 'no_line', said: 'No answer from your Mac, so it may not have arrived. Check before you send it again.' };
      await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
    }
  }
}

export const messageOf = (error: unknown): string => (error instanceof FilesProblem ? error.message : 'Something went wrong. Try again.');
