'use client';

import { Button } from '@/components/ui';
import type { RecordingView } from '@/lib/tic/skillRecording';
import type { Act } from './shared';

/**
 * Shows in Tic while it is watching a tab, with Stop one press away, and while the steps of a recording wait to be checked.
 * It is the only sign in Tic that a recording is on, so it stays until the recording is stopped or the steps are dealt with.
 */
export function RecordingBanner({ tic, recording, act, onCheck }: { tic: string; recording: RecordingView | null; act: Act; onCheck: () => void }) {
  if (!recording) return null;
  if (recording.state === 'recording') {
    return (
      <div role="status" className="mx-4 mt-2 flex flex-wrap items-center gap-2 rounded-2xl border border-danger/50 bg-danger/10 px-3 py-2 text-[15px] leading-6 text-ink-100">
        <span className="mr-auto min-w-0 break-words">Tic is watching {recording.host} in {recording.browser}. Do the task once.</span>
        <Button tone="stop" filled className="min-h-11" onClick={() => void act({ do: 'record.stop', tic })}>Stop</Button>
      </div>
    );
  }
  return (
    <div role="status" className="mx-4 mt-2 flex flex-wrap items-center gap-2 rounded-2xl border border-ink-600 px-3 py-2 text-[15px] leading-6 text-ink-100">
      <span className="mr-auto min-w-0 break-words">The steps are waiting to be checked. Nothing is kept until you tap Keep.</span>
      <Button className="min-h-11" onClick={() => void act({ do: 'record.cancel', tic })}>Discard</Button>
      <Button tone="good" filled className="min-h-11" onClick={onCheck}>Check the steps</Button>
    </div>
  );
}
