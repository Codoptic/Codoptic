'use client';
/**
 * The line for one picture job in a chat: what is happening and the seconds so far, with Stop while it is made; afterwards
 * Try again, Change it and Use it. The state comes from the server each time, so a reload shows the same line.
 */
import { useEffect, useState } from 'react';
import type { JobView } from '@/lib/media/jobView';

export interface PictureProgressProps {
  jobId: string;
  /** Fills the message box with the picture's words, the picture attached, so the person can change them. */
  onChangeIt?: (job: JobView) => void;
  /** Attaches the finished picture to the message. */
  onUse?: (job: JobView) => void;
}

const STOPPED_WORDS = 'Stopped. Nothing was saved.';

export function PictureProgress({ jobId, onChangeIt, onUse }: PictureProgressProps) {
  const [job, setJob] = useState<JobView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Read the line's state; poll once a second only while the picture is still being made.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const res = await fetch(`/api/pictures/jobs/${encodeURIComponent(jobId)}`).catch(() => null);
      if (!live) return;
      if (!res || !res.ok) {
        setNote('This picture is no longer known here.');
        return;
      }
      const body = (await res.json()) as { job: JobView };
      if (!live) return;
      setJob(body.job);
      if (!body.job.terminal) timer = setTimeout(read, 1000);
    };
    void read();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [jobId]);

  const stop = async () => {
    setBusy(true);
    const res = await fetch(`/api/pictures/jobs/${encodeURIComponent(jobId)}/stop`, { method: 'POST' }).catch(() => null);
    setBusy(false);
    if (res?.ok) setJob(((await res.json()) as { job: JobView }).job);
    else setNote('Could not stop it. Try again.');
  };

  const again = async () => {
    setBusy(true);
    setNote(null);
    const res = await fetch(`/api/pictures/jobs/${encodeURIComponent(jobId)}/again`, { method: 'POST' }).catch(() => null);
    setBusy(false);
    const body = (await res?.json().catch(() => null)) as { job?: JobView; error?: { message?: string } } | null;
    if (res?.ok && body?.job) setJob(body.job);
    else setNote(body?.error?.message ?? 'Could not try again.');
  };

  if (!job) return <p role="status" className="text-[12px] text-ink-400">{note ?? 'Reading the picture…'}</p>;

  if (!job.terminal) {
    return (
      <div role="status" aria-live="polite" className="flex flex-wrap items-center gap-2 text-[12px] text-ink-400">
        <span className="min-w-0 flex-1">{job.progress} <span className="tabular-nums">{job.seconds} s</span></span>
        <button type="button" onClick={() => void stop()} disabled={busy} className="rounded px-2 py-1 hover:bg-raised disabled:opacity-50">Stop</button>
      </div>
    );
  }

  const stopped = job.status === 'cancelled';
  const failed = job.status !== 'done';
  return (
    <div className="flex flex-col gap-1.5 text-[12px] text-ink-400">
      <p role="status" className={failed ? 'text-ink-200' : 'text-ink-400'}>
        {job.status === 'done' ? 'Picture ready.' : stopped ? STOPPED_WORDS : job.error ?? job.progress}
      </p>
      <div className="flex flex-wrap gap-2">
        {failed && job.status !== 'refused' ? (
          <button type="button" onClick={() => void again()} disabled={busy} className="rounded px-2 py-1 hover:bg-raised disabled:opacity-50">Try again</button>
        ) : null}
        {job.status === 'done' && onChangeIt ? (
          <button type="button" onClick={() => onChangeIt(job)} className="rounded px-2 py-1 hover:bg-raised">Change it</button>
        ) : null}
        {job.status === 'done' && onUse ? (
          <button type="button" onClick={() => onUse(job)} className="rounded px-2 py-1 hover:bg-raised">Use it</button>
        ) : null}
      </div>
      {note ? <p role="status">{note}</p> : null}
    </div>
  );
}
