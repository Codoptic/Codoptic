'use client';

import { Film } from 'lucide-react';
import type { Job, Shot } from '@/lib/costudio/types';
import type { ClipControl } from '../client/useClipSetup';
import { clipStatus, failedClip } from '../model/clipState';
import { ClipSetupPanel } from './ClipSetupPanel';
import { makeChoicesFor, MAX_PART_SECONDS, measuredSecondsPerClip } from '@/lib/costudio/clips/parts';

export interface ClipMakerProps {
  shot: Shot;
  number: number;
  jobs: Job[];
  clip: ClipControl;
  onStopJob: (jobId: string) => void;
}

const BUTTON = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-600 px-3 text-sm text-ink-100 hover:border-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40 md:min-h-9';

/** The "Make a real clip" button of one shot, what it says about the clip, its progress and Stop, and the one-time set-up panel. */
export function ClipMaker({ shot, number, jobs, clip, onStopJob }: ClipMakerProps) {
  const status = clipStatus(shot, jobs, clip.view);
  const failed = failedClip(shot, jobs);
  const tip = '5 to 10 minutes, free on this Mac';
  // A shot longer than one clip offers the two ways to make it: one clip with a slow move, or the shot filled with every clip it needs.
  // Once a clip has finished on this Mac its time is used for the estimate; until then the plain range.
  const choices = shot.seconds > MAX_PART_SECONDS ? makeChoicesFor(shot.seconds, measuredSecondsPerClip(jobs)) : null;
  const panel = clip.panelOpen && clip.view ? (
    <ClipSetupPanel view={clip.view} waiting={clip.pendingShot === shot.id} onYes={() => void clip.yes()} onStop={() => void clip.stop()} onClose={clip.closePanel} />
  ) : null;

  return (
    <div className="grid gap-2" data-clip-shot={shot.id}>
      {status.kind === 'making' ? (
        <div className="grid gap-1">
          <span role="progressbar" aria-label={`Clip progress for shot ${number}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={status.progress === null ? undefined : Math.round(status.progress * 100)} className="block h-1.5 overflow-hidden rounded bg-ink-800">
            <span className="block h-full bg-accent motion-safe:transition-[width]" style={{ width: `${Math.round((status.progress ?? 0.15) * 100)}%` }} />
          </span>
          <p role="status" className="text-xs text-ink-300">{status.says}</p>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {status.kind === 'cannot' || status.kind === 'making' ? null : status.kind === 'loading' ? (
          <button type="button" disabled className={BUTTON}><Film size={16} strokeWidth={1.8} aria-hidden />Checking this Mac…</button>
        ) : status.kind === 'settingUp' ? (
          <button type="button" aria-expanded={clip.panelOpen} onClick={() => (clip.panelOpen ? clip.closePanel() : clip.openPanel())} title={tip} className={BUTTON}><Film size={16} strokeWidth={1.8} aria-hidden />Set-up running</button>
        ) : status.kind === 'noStill' ? (
          <button type="button" disabled title={tip} className={BUTTON}><Film size={16} strokeWidth={1.8} aria-hidden />Make a real clip</button>
        ) : choices ? (
          choices.map((c) => (
            <button key={c.parts} type="button" onClick={() => void clip.request(shot.id, c.parts)} title={`About ${c.minutes.low} to ${c.minutes.high} minutes, free on this Mac`} className={BUTTON}>
              <Film size={16} strokeWidth={1.8} aria-hidden />{`${c.label} (about ${c.minutes.low} to ${c.minutes.high} min)`}
            </button>
          ))
        ) : (
          <button type="button" onClick={() => void clip.request(shot.id)} title={tip} className={BUTTON}><Film size={16} strokeWidth={1.8} aria-hidden />Make a real clip</button>
        )}
        {status.kind === 'making' ? (
          <button type="button" onClick={() => onStopJob(status.job)} className={BUTTON}>Stop the clip</button>
        ) : null}
      </div>
      {status.kind === 'cannot' ? <p role="status" className="text-xs text-ink-400">{status.says}</p> : null}
      {status.kind === 'noStill' ? <p className="text-xs text-ink-400">Make a picture first.</p> : null}
      {clip.pendingShot === shot.id && !clip.panelOpen ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-400">
          <p>The clip for this shot starts when set-up is done.</p>
          <button type="button" onClick={clip.cancelWaiting} className="underline underline-offset-2 hover:text-ink-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">Cancel the waiting clip</button>
        </div>
      ) : null}
      {failed && status.kind !== 'making' ? <p className="text-xs text-red-300">Clip failed: {failed.says}</p> : null}
      {clip.note ? <p role="status" className="text-xs text-ink-300">{clip.note}</p> : null}
      {panel}
    </div>
  );
}
