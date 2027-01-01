'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';

interface Preview { path: string; status: 'new' | 'changed'; content: string; size: number; shown: number }
interface TrustView { trusted: boolean; instructionHash: string; files: number; previews: Preview[]; unchanged: string[]; omitted: string[] }

/**
 * The trust question of a comparison's refusal (V1-E7 point 2). It shows the folder's instruction files with what they say, the
 * same text the run's trust card shows, and one press trusts that set. Nothing is trusted until the press.
 */
export function FolderTrust({ projectRoot, onTrusted }: { projectRoot: string; onTrusted: () => void }) {
  const [view, setView] = useState<TrustView | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    fetch(`/api/code-space/folder-trust?root=${encodeURIComponent(projectRoot)}`, { cache: 'no-store' })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as TrustView & { error?: string };
        if (!response.ok) throw new Error(body.error ?? 'The instruction files could not be read.');
        return body;
      })
      .then((body) => { if (current) setView(body); })
      .catch((error: unknown) => { if (current) setProblem(error instanceof Error ? error.message : 'The instruction files could not be read.'); });
    return () => { current = false; };
  }, [projectRoot]);

  const trust = async () => {
    if (!view) return;
    setBusy(true);
    setProblem('');
    const response = await fetch('/api/code-space/folder-trust', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root: projectRoot, instructionHash: view.instructionHash }),
    }).catch(() => null);
    const body = (await response?.json().catch(() => null)) as { error?: string } | null;
    setBusy(false);
    if (response?.ok) onTrusted();
    else setProblem(body?.error ?? 'Could not trust the files.');
  };

  return (
    <section aria-labelledby="folder-trust-title" className="space-y-3 rounded-xl border border-ink-600 p-3 text-[14px] text-ink-200">
      <h4 id="folder-trust-title" className="font-medium text-ink-100">Trust this project&apos;s files?</h4>
      {problem && <p role="alert" className="text-danger">{problem}</p>}
      {!view && !problem && <p>Reading the files…</p>}
      {view && view.files === 0 && <p>This folder has no instruction files to trust.</p>}
      {view && view.files > 0 && (
        <>
          <p>Until you trust them, they are shown to the agent as data only, and its agents and skills are not used. Read what they say first.</p>
          {view.previews.map((preview) => (
            <div key={preview.path} className="space-y-1">
              <p className="break-all font-mono text-[13px] text-ink-100">{preview.status === 'new' ? 'New' : 'Changed'}: {preview.path}</p>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-ink-700 bg-ink-950 p-2 font-mono text-[13px] text-ink-200">{preview.content}</pre>
              {preview.shown < preview.size && <p className="text-[13px] text-ink-400">Only the first {preview.shown} of {preview.size} characters are shown.</p>}
            </div>
          ))}
          {view.unchanged.length > 0 && <p className="text-[13px] text-ink-400">Already trusted, unchanged: {view.unchanged.join(', ')}</p>}
          {view.omitted.length > 0 && <p className="text-[13px] text-ink-400">Too long to show, so they are named only: {view.omitted.join(', ')}</p>}
          <Button filled className="min-h-11" disabled={busy} onClick={() => void trust()}>Trust these files</Button>
        </>
      )}
    </section>
  );
}
