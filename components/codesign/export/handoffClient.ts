/** Hand to Code: the calls it makes and the words it puts in the message box. The package goes into the project as the existing hand-off route writes it. */

export interface StagedHandoff {
  stamp: string;
  files: string[];
  brief: string;
}

export interface SentHandoff {
  target: string;
  files: number;
}

export type HandoffResult<T> = ({ ok: true } & T) | { ok: false; error: string };

async function post<T>(designId: string, body: unknown): Promise<HandoffResult<T>> {
  try {
    const res = await fetch(`/api/codesign/${designId}/handoff`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { ok: false, error: typeof data.error === 'string' ? data.error : 'The hand-off could not be made. Try again.' };
    return { ok: true, ...(data as T) };
  } catch {
    return { ok: false, error: 'Could not reach Codoptic. Check that it is running on this Mac, then try again.' };
  }
}

/** Packs the design for Code. Nothing is sent to a project yet. */
export function stageHandoff(designId: string): Promise<HandoffResult<StagedHandoff>> {
  return post<StagedHandoff>(designId, {});
}

/** Writes the staged package into a project folder the person named. */
export function sendHandoff(designId: string, stamp: string, projectDir: string): Promise<HandoffResult<SentHandoff>> {
  return post<SentHandoff>(designId, { stamp, projectDir });
}

/** Where the package sits inside a project, in plain words. */
export function packFolder(designId: string, stamp: string): string {
  return `codesign-handoff/${designId}/${stamp}`;
}

/** The words that start the coding request. Editable by the person; never sent by Codesign. */
export function requestWords(title: string, designId: string, stamp: string): string {
  const name = title.trim() || 'this design';
  return `Build ${name} as described in ${packFolder(designId, stamp)}/BRIEF.md. Start with the first screen or slide and check each piece against the design.`;
}

/** A folder the person typed: an absolute path, with no "..", as the send route also requires. */
export function looksLikeFolder(path: string): boolean {
  const p = path.trim();
  return (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)) && !p.split(/[\\/]/).includes('..');
}
