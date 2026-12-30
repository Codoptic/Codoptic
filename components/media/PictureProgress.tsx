'use client';
/**
 * The line for one picture job in a chat. While it is made: what is happening, the seconds, and Stop. A paid picture first shows its
 * cost and waits for a yes. Afterwards: Try again, Change it and Use it. The state comes from the server, so a reload shows the same
 * line, and a failed read keeps the last line and tries again.
 */
import { Check, Pencil, Play, RotateCcw, Square, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import type { JobView } from '@/lib/media/jobView';

export interface PictureProgressProps {
  jobId: string;
  /** A job that no longer exists shows nothing: the picture's own card is all that is left. */
  quietWhenGone?: boolean;
  /** False: a try again makes another version beside this picture, and this line stays on this picture. */
  followsAgain?: boolean;
  /** Called with the new job when a try again starts, so its own line can be shown. */
  onAgainStarted?: (job: JobView) => void;
  /** Puts the words back in the message box and attaches the picture. */
  onChangeIt?: (job: JobView, file: File) => void;
  /** Attaches the picture to the message box. */
  onUse?: (job: JobView, file: File) => void;
  /** 'row': a finished picture shows only its actions, icon first with the name for screen readers. Used under a picture card. */
  variant?: 'line' | 'row';
}

const GONE = 'This picture is no longer known here.';

/** One size for every action under a picture: 44 px to touch on a phone, and the same text size as the rest of the row. */
export const ROW_ACTION = 'min-h-[44px] min-w-[44px] justify-center px-2 text-[13px] md:min-h-9 md:min-w-0';

/** The picture a finished job made, as a file for the message box. Reads the job's own output only. */
export async function pictureFileOf(job: JobView): Promise<File> {
  const res = await fetch(`${pictureRoute()}/jobs/${encodeURIComponent(job.id)}/picture/1`);
  if (!res.ok) throw new Error('The picture could not be read.');
  const blob = await res.blob();
  const ext = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/webp' ? 'webp' : 'png';
  return new File([blob], `${job.model.split('/').pop()}-picture.${ext}`, { type: blob.type });
}

/** The picture routes on this Mac, or the same routes through the phone's gateway. */
const pictureRoute = (): string => (typeof window !== 'undefined' && window.location.pathname.startsWith('/phone') ? '/api/phone/pictures' : '/api/pictures');

export function PictureProgress({ jobId, quietWhenGone = false, followsAgain = true, onAgainStarted, onChangeIt, onUse, variant = 'line' }: PictureProgressProps) {
  const [activeId, setActiveId] = useState(jobId);
  const [gone, setGone] = useState(false);
  const [job, setJob] = useState<JobView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const failures = useRef(0);

  // Poll the job in state, not the prop: after Try again the new job is the one on the line.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      let res: Response | null = null;
      try {
        res = await fetch(`${pictureRoute()}/jobs/${encodeURIComponent(activeId)}`);
      } catch {
        res = null;
      }
      if (!live) return;
      if (res?.status === 404) {
        if (quietWhenGone) setGone(true);
        else setNote(GONE);
        return;
      }
      if (!res || !res.ok) {
        // A failed read keeps the last line and reads again, a little later each time.
        failures.current += 1;
        timer = setTimeout(read, Math.min(15_000, 1_000 * 2 ** Math.min(failures.current, 4)));
        return;
      }
      failures.current = 0;
      const body = (await res.json()) as { job: JobView };
      if (!live) return;
      setNote(null);
      setJob(body.job);
      if (!body.job.terminal && !body.job.needsApproval) timer = setTimeout(read, 1_000);
    };
    void read();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [activeId]);

  const act = async (path: string, init?: RequestInit): Promise<{ job?: JobView; needsApproval?: boolean } | null> => {
    setBusy(true);
    setNote(null);
    const res = await fetch(`${pictureRoute()}${path}`, { method: 'POST', ...init }).catch(() => null);
    setBusy(false);
    const body = (await res?.json().catch(() => null)) as { job?: JobView; needsApproval?: boolean; error?: { message?: string } } | null;
    if (res?.ok && body?.job) return body;
    setNote(body?.error?.message ?? 'That did not work. Try again.');
    return null;
  };

  const stop = async () => {
    const done = await act(`/jobs/${encodeURIComponent(activeId)}/stop`);
    if (done?.job) setJob(done.job);
  };

  const again = async () => {
    const done = await act(`/jobs/${encodeURIComponent(activeId)}/again`);
    if (!done?.job) return;
    if (!followsAgain) {
      // Another version: this line stays on this picture, and the new one is shown beside it.
      setNote('Making another version. It will appear here.');
      onAgainStarted?.(done.job);
      return;
    }
    failures.current = 0;
    setJob(done.job);
    setActiveId(done.job.id);
  };

  const approve = async () => {
    const done = await act(`/jobs/${encodeURIComponent(activeId)}/approve`);
    if (done?.job) setJob(done.job);
  };

  const attach = async (action: ((job: JobView, file: File) => void) | undefined) => {
    if (!job || !action) return;
    try {
      action(job, await pictureFileOf(job));
    } catch {
      setNote('The picture could not be read. Try again.');
    }
  };

  if (gone) return null;
  if (!job && variant === 'row') return null;
  if (!job) return <p role="status" className="text-[13px] text-ink-400">{note ?? 'Reading the picture…'}</p>;

  if (job.needsApproval) {
    const cost = job.estimateUsd === null ? 'The price is not known, so the cost is unknown.' : `Estimated cost $${job.estimateUsd.toFixed(2)}.`;
    return (
      <div className="flex flex-col gap-2 text-[13px] text-ink-300">
        <p role="status">Waiting for your yes to make this picture with {job.model}. {cost} The words are sent to that provider.</p>
        <div className="flex flex-wrap gap-2">
          <Button icon={Play} tone="go" filled busy={busy} onClick={() => void approve()} className="min-h-[44px] md:min-h-9">Approve and make it</Button>
          <Button icon={X} tone="plain" filled busy={busy} onClick={() => void stop()} className="min-h-[44px] md:min-h-9">Cancel</Button>
        </div>
        {note ? <p role="status" className="text-[13px] text-danger">{note}</p> : null}
      </div>
    );
  }

  if (!job.terminal) {
    return (
      <div role="status" aria-live="polite" className="flex flex-wrap items-center gap-2 text-[13px] text-ink-400">
        <span className="min-w-0 flex-1">{job.progress} <span className="tabular-nums">{job.seconds} s</span></span>
        <Button icon={Square} tone="plain" filled busy={busy} onClick={() => void stop()} className="min-h-[44px] md:min-h-9">Stop</Button>
        {note ? <span role="status">{note}</span> : null}
      </div>
    );
  }

  const done = job.status === 'done';
  const stopped = job.status === 'cancelled';
  if (variant === 'row' && done) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        {onChangeIt ? (
          <Button icon={Pencil} tone="plain" onClick={() => void attach(onChangeIt)} className={ROW_ACTION}><span className="sr-only md:not-sr-only">Change it</span></Button>
        ) : null}
        <Button icon={RotateCcw} tone="plain" busy={busy} onClick={() => void again()} className={ROW_ACTION}><span className="sr-only md:not-sr-only">Try again</span></Button>
        {note ? <p role="status" className="text-[13px] text-danger">{note}</p> : null}
      </div>
    );
  }
  const message = done ? 'Picture ready.' : stopped ? 'Stopped. Nothing was saved.' : job.error ?? job.progress;
  return (
    <div className="flex flex-col gap-2 text-[13px] text-ink-300">
      <p role="status">{message}</p>
      <div className="flex flex-wrap gap-2">
        {job.status !== 'refused' ? (
          <Button icon={RotateCcw} tone="plain" filled busy={busy} onClick={() => void again()} className="min-h-[44px] md:min-h-9">Try again</Button>
        ) : null}
        {done && onChangeIt ? (
          <Button icon={Pencil} tone="plain" filled onClick={() => void attach(onChangeIt)} className="min-h-[44px] md:min-h-9">Change it</Button>
        ) : null}
        {done && onUse ? (
          <Button icon={Check} tone="plain" filled onClick={() => void attach(onUse)} className="min-h-[44px] md:min-h-9">Use it</Button>
        ) : null}
      </div>
      {note ? <p role="status" className="text-[13px] text-danger">{note}</p> : null}
    </div>
  );
}
