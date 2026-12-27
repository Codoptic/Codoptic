'use client';

import { ExternalLink, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import type { GitResult, PullView } from '@/lib/remote/projectGit';
import { CHECK_TONE, readPull } from './gitApi';

type Loaded = { pull: PullView | null; unavailable?: string };

/** The branch's pull request with its checks, or a form to open one, filled in from the commits. */
export function GitPullCard({ projectId, live, stamp, adds, run }: { projectId: string; live: boolean; stamp: number; adds: string[]; run: (name: string, action: Record<string, unknown>) => Promise<GitResult> }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  const [form, setForm] = useState<{ title: string; body: string; draft: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    readPull(projectId)
      .then((value) => {
        if (!live) return;
        setLoaded(value);
        setProblem(null);
      })
      .catch(() => live && setProblem('The pull request could not be read.'));
    return () => {
      live = false;
    };
  }, [projectId, stamp, again]);

  const open = async () => {
    setForm({ title: adds[0] ?? '', body: adds.slice(0, 10).map((subject) => `- ${subject}`).join('\n'), draft: false });
    setFailure(null);
  };
  const send = async () => {
    if (!form?.title.trim()) return;
    setBusy(true);
    setFailure(null);
    const result = await run('open', { do: 'open_pull', title: form.title.trim(), body: form.body, draft: form.draft });
    setBusy(false);
    if (result.ok) {
      setForm(null);
      setAgain((n) => n + 1);
    } else setFailure(result.said);
  };

  return (
    <section aria-labelledby="pull-request" className="space-y-3">
      <div className="flex items-center gap-2">
        <h2 id="pull-request" className="min-w-0 flex-1 text-base font-semibold text-ink-100">Pull request</h2>
        <IconButton icon={RefreshCw} label="Refresh the pull request" tip="Refresh the checks" disabled={!live} onClick={() => setAgain((n) => n + 1)} />
      </div>
      {problem && <p role="alert" className="flex flex-wrap items-center gap-3 text-danger">{problem}<button type="button" onClick={() => setAgain((n) => n + 1)} className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-4">Try again</button></p>}
      {!loaded && !problem && <p role="status" className="text-sm text-ink-400">Reading the pull request…</p>}
      {loaded?.unavailable && <p className="text-base leading-6 text-ink-300">{loaded.unavailable}</p>}
      {loaded && !loaded.unavailable && !loaded.pull && !form && (
        <div className="space-y-2">
          <p className="text-base text-ink-300">{adds.length ? 'No pull request for this branch yet.' : 'Nothing to put in a pull request. Commit on a new branch first.'}</p>
          <Button tone="go" filled className="min-h-11" disabled={!live || !adds.length} onClick={() => void open()}>Open a pull request</Button>
        </div>
      )}
      {form && (
        <form className="space-y-3 rounded-2xl border border-ink-700 p-4" onSubmit={(event) => { event.preventDefault(); void send(); }}>
          <label className="block">
            <span className="mb-1 block text-sm text-ink-300">Title</span>
            <input value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} maxLength={200} required className="block min-h-11 w-full rounded-xl border border-ink-600 bg-ink-950 px-3 py-2 text-base text-ink-100" />
          </label>
          <label className="block">
            <span className="mb-1 block text-sm text-ink-300">Description</span>
            <textarea value={form.body} onChange={(event) => setForm({ ...form, body: event.target.value })} rows={5} maxLength={8_000} className="block w-full resize-y rounded-xl border border-ink-600 bg-ink-950 px-3 py-2 text-base leading-6 text-ink-100" />
          </label>
          <label className="flex min-h-11 items-center gap-3 text-base text-ink-200">
            <input type="checkbox" className="h-5 w-5" checked={form.draft} onChange={(event) => setForm({ ...form, draft: event.target.checked })} />
            Open as a draft
          </label>
          {failure && <p role="alert" className="text-sm text-danger">{failure}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" tone="go" filled className="min-h-11" busy={busy} disabled={!live || busy || !form.title.trim()}>Open pull request</Button>
            <Button className="min-h-11" disabled={busy} onClick={() => setForm(null)}>Cancel</Button>
          </div>
          <p className="text-sm leading-5 text-ink-400">The branch is pushed first if it is not on the remote yet.</p>
        </form>
      )}
      {loaded?.pull && (
        <article className="space-y-3 rounded-2xl border border-ink-700 p-4">
          <p className="text-base leading-6 text-ink-100"><span className="text-ink-400">#{loaded.pull.number}</span> {loaded.pull.title}</p>
          <p className="text-sm text-ink-300">{loaded.pull.state} · {loaded.pull.review}</p>
          <a href={loaded.pull.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-2 text-[15px] font-medium text-accent">Open on GitHub<ExternalLink size={16} aria-hidden /></a>
          {loaded.pull.checks.length ? (
            <ul className="divide-y divide-ink-700 border-t border-ink-700" aria-label="Checks">
              {loaded.pull.checks.map((check) => (
                <li key={check.name} className="flex min-h-11 items-center gap-3 py-1">
                  <span className="min-w-0 flex-1 truncate text-[15px] text-ink-100">{check.name}</span>
                  <span className={`shrink-0 text-[14px] font-medium ${CHECK_TONE[check.state] ?? 'text-ink-300'}`}>{check.state}</span>
                  {check.url && <a href={check.url} target="_blank" rel="noreferrer" className="-mr-1 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-1 text-[14px] text-accent underline underline-offset-4">Details<span className="sr-only"> for {check.name}</span></a>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-400">No checks have reported yet.</p>
          )}
        </article>
      )}
    </section>
  );
}
