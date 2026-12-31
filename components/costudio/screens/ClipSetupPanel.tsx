'use client';

import { gigabytes } from '@/components/settings/PicturesSettings';
import type { ClipSetupView } from '@/lib/costudio/clips/view';

export interface ClipSetupPanelProps {
  view: ClipSetupView;
  /** True when a clip of this shot waits for the set-up to end. */
  waiting: boolean;
  onYes: () => void;
  onStop: () => void;
  onClose: () => void;
}

/**
 * The one-time set-up of clips on this Mac: what is downloaded, its size, the free space and the licences, with one Yes. While it
 * runs it shows the step and Stop. The wording follows the picture set-up in Settings.
 */
export function ClipSetupPanel({ view, waiting, onYes, onStop, onClose }: ClipSetupPanelProps) {
  return (
    <section aria-label="Make a real clip on this Mac" className="grid gap-2 rounded-lg border border-ink-700 bg-ink-900 p-3 text-sm text-ink-200">
      <p className="font-medium text-ink-100">Make a real clip on this Mac</p>
      {view.state === 'notSetUp' ? (
        <>
          <p>
            A free video model on this Mac turns this shot&apos;s picture into a short moving clip. It is about {view.downloadBytes === null ? 'an unknown size' : gigabytes(view.downloadBytes)} to download, and {view.freeBytes === null ? 'the free space is unknown' : `${gigabytes(view.freeBytes)} is free here`}. It is free and stays on this Mac. A clip takes about 5 minutes.
          </p>
          <p className="text-xs text-ink-400">Needs {view.memoryNeededGb} GB of memory. Licences: {view.licences.join(', ')}.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onYes} className="inline-flex min-h-11 items-center rounded-lg bg-accent px-3 text-sm font-medium text-ink-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-9">Yes, download and set up</button>
            <button type="button" onClick={onClose} className="inline-flex min-h-11 items-center rounded-lg border border-ink-600 px-3 text-sm text-ink-100 hover:border-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-9">Not now</button>
          </div>
        </>
      ) : null}
      {view.state === 'settingUp' ? (
        <>
          <p role="status">{view.says ?? (view.step ? `Step ${view.stepNumber} of ${view.steps}: ${view.step}` : 'Setting up…')}</p>
          <progress className="w-full" value={view.stepNumber} max={Math.max(1, view.steps)} aria-label="Set-up progress" />
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onStop} className="inline-flex min-h-11 items-center rounded-lg border border-ink-600 px-3 text-sm text-ink-100 hover:border-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-9">Stop</button>
          </div>
        </>
      ) : null}
      {view.state === 'ready' ? <p>Ready. Clips are made on this Mac.</p> : null}
      {view.state === 'cannot' && view.why ? <p>{view.why}</p> : null}
      {waiting && view.state !== 'ready' ? <p className="text-xs text-ink-400">The clip for this shot starts when set-up is done.</p> : null}
    </section>
  );
}
