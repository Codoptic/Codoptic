'use client';

import { FileDiff, FlaskConical, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button, IconButton } from '@/components/ui';
import { countChanges } from '@/lib/code-space/lineDiff';
import type { DiffConfirmationState } from './workspace/types';

/** The run has finished editing and waits: keep the changes and check them, or undo them all. */
export function ReviewGateCard({ review, onDecide, onShowChanges }: { review: DiffConfirmationState; onDecide: (decision: 'confirm' | 'cancel') => void; onShowChanges: () => void }) {
  const [undoing, setUndoing] = useState(false);
  const count = review.files.length === 1 ? '1 file' : `${review.files.length} files`;
  const { additions, deletions } = countChanges(review.unifiedDiff);
  return (
    <section aria-label="Changes waiting for you" className="rounded-xl border border-warn/60 bg-ink-850 p-3">
      <p className="text-sm font-semibold text-ink-100">Keep these changes?</p>
      <p className="mt-0.5 text-[13px] leading-5 text-ink-400">
        {count}, <span className="tabular-nums text-accent-cool">+{additions}</span> <span className="tabular-nums text-danger">-{deletions}</span>. Keeping them runs the project&apos;s checks next.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button icon={FlaskConical} tone="good" filled onClick={() => onDecide('confirm')}>Keep and check</Button>
        <IconButton icon={FileDiff} label="Look at the changes" tone="go" onClick={onShowChanges} />
        <IconButton icon={Undo2} label="Undo them all" tone="stop" onClick={() => setUndoing(true)} />
      </div>
      <ConfirmDialog
        open={undoing}
        title={`Undo changes to ${count}?`}
        message="Every file goes back to how it was before this run. New files are deleted."
        confirmLabel="Undo them all"
        onCancel={() => setUndoing(false)}
        onConfirm={() => {
          setUndoing(false);
          onDecide('cancel');
        }}
      />
    </section>
  );
}
