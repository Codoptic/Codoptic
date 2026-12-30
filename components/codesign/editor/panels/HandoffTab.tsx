'use client';

import { useState } from 'react';
import { boardIdsInOrder } from '@/lib/codesign/order';
import type { PanelProps } from './types';

/** Stages a hand-off for Code. Sending it into a project folder needs a folder the person names and a second press. */
export function HandoffTab({ design }: PanelProps) {
  const designId = design.id;
  const boardIds = boardIdsInOrder(design);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [staged, setStaged] = useState<{ stamp: string } | null>(null);
  const [folder, setFolder] = useState('');
  async function stage() {
    setBusy(true);
    setMessage(null);
    const res = await fetch(`/api/codesign/${designId}/handoff`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ boards: boardIds }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (res.ok && body.stamp) {
      setStaged({ stamp: body.stamp });
      setMessage('Staged for Code. Nothing has been sent yet.');
    } else setMessage(body.error ?? 'The hand-off could not be staged.');
  }
  async function send() {
    if (!staged || !folder.trim()) return;
    setBusy(true);
    const res = await fetch(`/api/codesign/${designId}/handoff`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stamp: staged.stamp, projectDir: folder.trim() }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    setMessage(res.ok ? `Sent ${body.files ?? ''} files to ${body.target ?? 'the project folder'}.` : body.error ?? 'The hand-off could not be sent.');
  }
  return (
    <section className="space-y-3 p-3 text-sm text-ink-100" aria-label="Hand to Code">
      <p className="text-ink-400">Packs every board with its words, pictures and a brief. Nothing starts a coding run.</p>
      <button type="button" disabled={busy} onClick={stage} className="min-h-9 w-full rounded-md bg-accent px-3 text-ink-950 disabled:opacity-50 md:min-h-0 md:py-1.5">Stage hand-off</button>
      {staged ? (
        <div className="space-y-2">
          <label className="block text-ink-300" htmlFor="handoff-folder">Project folder</label>
          <input id="handoff-folder" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="/path/to/project" className="min-h-9 w-full rounded-md border border-ink-700 bg-ink-950 px-2 md:min-h-0 md:py-1" />
          <button type="button" disabled={busy || !folder.trim()} onClick={send} className="min-h-9 w-full rounded-md border border-ink-700 px-3 disabled:opacity-50 md:min-h-0 md:py-1.5">Send to this folder</button>
        </div>
      ) : null}
      {message ? <p role="status" className="text-ink-300">{message}</p> : null}
    </section>
  );
}
