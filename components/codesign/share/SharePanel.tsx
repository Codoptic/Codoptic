'use client';

import { useCallback, useEffect, useId, useState } from 'react';

/** What the panel reads from the share route. Keys never come back: a link's key is shown once, when it is made. */
interface LinkRow {
  id: string;
  title: string;
  /** True when the key is kept here, so Copy link works. */
  canCopy: boolean;
  createdAt: number;
  expiresAt: number | null;
  revision: number;
  snapshotAt: number;
  boards: number;
  endedAt: number | null;
  lastViewAt: number | null;
  views: number;
}
interface ShareComment {
  id: string;
  board?: string;
  text: string;
  name: string;
  at: number;
}
interface ShareState {
  design: { id: string; title: string; revision: number; boards: Array<{ id: string; name: string; kind: string }> };
  links: LinkRow[];
  /** Visitors' comments by link id, newest last. Shown as words from outside the app. */
  comments: Record<string, ShareComment[]>;
  remote: { on: boolean; address: string | null };
}

export type Expiry = '7d' | '30d' | 'never';
const EXPIRY_WORDS: Record<Expiry, string> = { '7d': '7 days', '30d': '30 days', never: 'No end' };

const date = (at: number) => new Date(at).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** A link is older than the design when the design has changed since its copy was made. */
export const isOlder = (link: LinkRow, revision: number) => link.endedAt === null && link.revision < revision;

/** The full address to send: the public address plus the path, with the key after the #. */
export function fullLink(address: string | null, path: string): string | null {
  return address ? `${address.replace(/\/+$/, '')}${path}` : null;
}

async function call<T>(designId: string, body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/codesign/${designId}/share`, body === undefined
      ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { ok: false, error: typeof data.error === 'string' ? data.error : 'That did not work. Try again.' };
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, error: 'That did not work. Check the connection and try again.' };
  }
}

export function SharePanel({ designId, boardId, onClose }: { designId: string; boardId?: string; onClose?: () => void }) {
  const titleId = useId();
  const [state, setState] = useState<ShareState | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [expiry, setExpiry] = useState<Expiry>('30d');
  const [made, setMade] = useState<{ url: string | null; title: string; leftOut: string[] } | null>(null);
  /** Copies an open link again: the key is asked for with the approval cookie, and only the owner's click gets it. */
  const copyOpen = async (linkId: string) => {
    const result = await call<{ path: string }>(designId, { action: 'reveal', linkId });
    if (!result.ok) return setError(result.error);
    const url = fullLink(state?.remote.address ?? null, result.data.path);
    if (!url) return setError('Turn on remote access to copy this link.');
    await navigator.clipboard?.writeText(url);
    setError('');
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stopping, setStopping] = useState<string | null>(null);

  const apply = useCallback((result: Awaited<ReturnType<typeof call<ShareState>>>) => {
    if (!result.ok) return setError(result.error);
    setState(result.data);
    setChosen((current) => (current.length ? current : boardId ? [boardId] : result.data.design.boards.slice(0, 1).map((b) => b.id)));
  }, [boardId]);

  const load = useCallback(() => call<ShareState>(designId).then(apply), [designId, apply]);

  useEffect(() => {
    call<ShareState>(designId).then(apply);
  }, [designId, apply]);

  async function create() {
    setBusy(true);
    setError('');
    const result = await call<{ path: string; leftOut: string[]; remote: { address: string | null } }>(designId, { action: 'create', boards: chosen, expiry });
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setMade({ url: fullLink(result.data.remote.address, result.data.path), title: state?.design.title ?? '', leftOut: result.data.leftOut ?? [] });
    void load();
  }

  async function update(linkId: string) {
    setBusy(true);
    setError('');
    const result = await call(designId, { action: 'update', linkId });
    setBusy(false);
    if (!result.ok) return setError(result.error);
    void load();
  }

  async function removeComment(linkId: string, commentId: string) {
    setBusy(true);
    setError('');
    const result = await call(designId, { action: 'deleteComment', linkId, commentId });
    setBusy(false);
    if (!result.ok) return setError(result.error);
    void load();
  }

  async function stop(linkId: string) {
    setBusy(true);
    setError('');
    const result = await call(designId, { action: 'stop', linkId });
    setBusy(false);
    setStopping(null);
    if (!result.ok) return setError(result.error);
    void load();
  }

  const toggle = (id: string) => setChosen((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));

  return (
    <section role="dialog" aria-modal="true" aria-labelledby={titleId} className="grid max-h-full w-full max-w-lg gap-4 overflow-auto rounded-xl border border-ink-700 bg-ink-900 p-5 text-ink-100">
      <header className="grid gap-2">
        <h2 id={titleId} className="text-base font-semibold">Share with a link</h2>
        <p className="text-sm text-ink-300">Anyone with this link can see these boards and comment. It works while this Mac is awake and Codoptic is open.</p>
      </header>

      {state && !state.remote.on && (
        <p role="status" className="rounded-lg border border-ink-700 p-3 text-sm text-ink-300">Turn on remote access first. Links work only while it is on.</p>
      )}

      {state && (
        <fieldset className="grid gap-2">
          <legend className="text-sm text-ink-300">Boards to share</legend>
          {state.design.boards.map((board) => (
            <label key={board.id} className="flex min-h-11 items-center gap-3 text-sm" title={board.kind}>
              <input type="checkbox" checked={chosen.includes(board.id)} onChange={() => toggle(board.id)} className="h-4 w-4 accent-[var(--accent,#4f8cff)]" />
              <span className="truncate">{board.name || 'Untitled board'}</span>
            </label>
          ))}
        </fieldset>
      )}

      <fieldset className="grid gap-2">
        <legend className="text-sm text-ink-300">Link ends</legend>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(EXPIRY_WORDS) as Expiry[]).map((choice) => (
            <label key={choice} className="flex min-h-11 items-center gap-2 rounded-lg border border-ink-700 px-3 text-sm">
              <input type="radio" name={`${titleId}-expiry`} checked={expiry === choice} onChange={() => setExpiry(choice)} />
              {EXPIRY_WORDS[choice]}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={create} disabled={busy || chosen.length === 0 || !state?.remote.on} className="min-h-11 rounded-lg bg-accent px-4 text-sm font-medium text-white disabled:opacity-50" title="Make a link to the chosen boards">
          Create link
        </button>
        {onClose && (
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-sm text-ink-200 hover:bg-ink-800">
            Close
          </button>
        )}
      </div>

      {made && (
        <div role="status" className="grid gap-2 rounded-lg border border-ink-700 p-3 text-sm">
          {made.leftOut.length > 0 && (
            <p role="status" className="rounded-lg border border-ink-700 p-3 text-sm text-ink-300">Left out, because their hidden details could not be removed: {made.leftOut.join(', ')}. The copy shows nothing in their place.</p>
          )}
          {made.url ? (
            <>
              <p className="text-ink-200">Copy this link now. It is not shown again.</p>
              <input readOnly value={made.url} aria-label="New link" onFocus={(e) => e.currentTarget.select()} className="min-h-11 w-full rounded-lg border border-ink-700 bg-transparent px-3 font-mono text-xs" />
              <button type="button" onClick={() => void navigator.clipboard?.writeText(made.url!)} className="min-h-11 justify-self-start rounded-lg px-3 text-ink-200 hover:bg-ink-800">Copy link</button>
            </>
          ) : (
            <p className="text-ink-300">The link was made, but its address is not set. Turn on remote access to see it.</p>
          )}
        </div>
      )}

      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}

      {state && (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium text-ink-200">Your links</h3>
          {state.links.length === 0 && <p className="text-sm text-ink-400">No links yet.</p>}
          <ul className="grid gap-2">
            {state.links.map((link) => {
              const older = isOlder(link, state.design.revision);
              return (
                <li key={link.id} className="grid gap-1 rounded-lg border border-ink-700 p-3 text-sm">
                  <p className="font-medium">
                    {link.endedAt !== null ? 'Stopped' : older ? 'Open, older than the design' : 'Open'} · {link.boards} {link.boards === 1 ? 'board' : 'boards'}
                  </p>
                  <p className="text-ink-400">Made {date(link.createdAt)} · {link.expiresAt === null ? 'No end' : `Ends ${date(link.expiresAt)}`}</p>
                  <p className="text-ink-400">{link.views === 0 ? 'Not viewed yet' : `Viewed ${link.views} ${link.views === 1 ? 'time' : 'times'}, last ${date(link.lastViewAt ?? link.createdAt)}`}</p>
                  {link.endedAt === null && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {link.canCopy && (
                        <button type="button" onClick={() => void copyOpen(link.id)} disabled={busy} className="min-h-11 rounded-lg px-3 text-ink-100 hover:bg-ink-800" title="Copy this link again. The key is kept by Codoptic on this Mac.">
                          Copy link
                        </button>
                      )}
                      {older && (
                        <button type="button" onClick={() => update(link.id)} disabled={busy} className="min-h-11 rounded-lg px-3 text-ink-100 hover:bg-ink-800" title="Copy the design as it is now. The link stays the same.">
                          Update link
                        </button>
                      )}
                      {stopping === link.id ? (
                        <>
                          <button type="button" onClick={() => stop(link.id)} disabled={busy} className="min-h-11 rounded-lg px-3 text-red-300 hover:bg-ink-800">Yes, stop this link</button>
                          <button type="button" onClick={() => setStopping(null)} className="min-h-11 rounded-lg px-3 text-ink-200 hover:bg-ink-800">Keep it</button>
                        </>
                      ) : (
                        <button type="button" onClick={() => setStopping(link.id)} className="min-h-11 rounded-lg px-3 text-ink-200 hover:bg-ink-800" title="The link stops working at once">Stop sharing</button>
                      )}
                    </div>
                  )}
                  {(state.comments?.[link.id] ?? []).length > 0 && (
                    <div className="grid gap-2 pt-2">
                      <p className="text-ink-300">Comments from the link ({state.comments[link.id]!.length})</p>
                      <ul className="grid gap-2">
                        {state.comments[link.id]!.map((comment) => {
                          const where = comment.board ? state.design.boards.find((b) => b.id === comment.board)?.name ?? 'a board' : 'the design';
                          return (
                            <li key={comment.id} className="grid gap-1 rounded-lg bg-ink-800/40 p-2">
                              <p className="text-xs text-ink-400">From the link · visitor: {comment.name || 'Someone'} · on {where} · {date(comment.at)}</p>
                              <p className="whitespace-pre-wrap break-words">{comment.text}</p>
                              <button type="button" onClick={() => void removeComment(link.id, comment.id)} disabled={busy} className="min-h-11 justify-self-start rounded-lg px-3 text-ink-200 hover:bg-ink-800">Delete comment</button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
