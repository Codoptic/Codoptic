'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { IconButton } from '@/components/ui';
import type { CommitFile, GitCommit } from '@/lib/remote/projectGit';
import { Counts, Diff } from '../parts';
import { ago, readCommit, readDiff } from './gitApi';

const FOLDED = 5;

/** The last commits, folded to a few. A tap shows what one commit changed, and a file in it shows its diff. */
export function GitCommits({ projectId, commits }: { projectId: string; commits: GitCommit[] }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [files, setFiles] = useState<Record<string, CommitFile[] | 'failed' | 'loading'>>({});
  const [diff, setDiff] = useState<{ key: string; text: string; cut: boolean } | { key: string; failed: string } | null>(null);

  const toggle = async (hash: string) => {
    if (open === hash) return setOpen(null);
    setOpen(hash);
    if (Array.isArray(files[hash])) return;
    setFiles((now) => ({ ...now, [hash]: 'loading' }));
    try {
      const view = await readCommit(projectId, hash);
      setFiles((now) => ({ ...now, [hash]: view.files }));
    } catch {
      setFiles((now) => ({ ...now, [hash]: 'failed' }));
    }
  };
  const showFile = async (hash: string, path: string) => {
    const key = `${hash}:${path}`;
    try {
      const view = await readDiff(projectId, { path, commit: hash });
      setDiff({ key, text: view.diff, cut: view.cut });
    } catch (error) {
      setDiff({ key, failed: error instanceof Error ? error.message : 'The diff could not be read.' });
    }
  };

  if (!commits.length) return <p className="text-base text-ink-300">No commits yet.</p>;
  const shown = all ? commits : commits.slice(0, FOLDED);
  return (
    <div className="space-y-2">
      <ul className="divide-y divide-ink-700 rounded-2xl border border-ink-700">
        {shown.map((commit) => {
          const listed = files[commit.hash];
          return (
            <li key={commit.hash}>
              <button type="button" aria-expanded={open === commit.hash} onClick={() => void toggle(commit.hash)} className="flex min-h-12 w-full items-center gap-2 px-4 py-2 text-left">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] text-ink-100">{commit.subject}</span>
                  <span className="block truncate text-[13px] text-ink-400">{commit.hash} · {commit.author} · {ago(commit.at)}</span>
                </span>
                <ChevronRight size={18} aria-hidden className={`shrink-0 text-ink-500 ${open === commit.hash ? 'rotate-90' : ''}`} />
              </button>
              {open === commit.hash && (
                <div className="space-y-1 px-4 pb-3">
                  {listed === 'loading' && <p className="text-sm text-ink-400">Reading the commit…</p>}
                  {listed === 'failed' && <p role="alert" className="text-sm text-danger">The commit could not be read.</p>}
                  {Array.isArray(listed) && !listed.length && <p className="text-sm text-ink-400">It changed no files.</p>}
                  {Array.isArray(listed) && listed.map((file) => (
                    <div key={file.path}>
                      <button type="button" onClick={() => void showFile(commit.hash, file.path)} className="flex min-h-11 w-full items-center gap-2 text-left">
                        <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink-100"><bdi>{file.path}</bdi></span>
                        <span className="shrink-0 text-[13px] text-ink-400">{file.kind}</span>
                        <Counts added={file.added} removed={file.removed} />
                      </button>
                      {diff?.key === `${commit.hash}:${file.path}` && (
                        <div className="pb-2">
                          {'failed' in diff ? <p role="alert" className="text-sm text-danger">{diff.failed}</p> : diff.text ? <Diff text={diff.text} /> : <p className="text-sm text-ink-400">No text to show.</p>}
                          {'cut' in diff && diff.cut && <p className="pt-1 text-sm text-ink-400">The rest is too long for a phone. Read it on your Mac.</p>}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!all && commits.length > FOLDED && <IconButton icon={ChevronDown} label={`Show all ${commits.length} commits`} tip={`All ${commits.length} commits`} tone="plain" className="!h-11 !w-11" onClick={() => setAll(true)} />}
    </div>
  );
}
