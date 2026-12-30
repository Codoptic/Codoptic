'use client';

import { useState } from 'react';
import type { AgentRunFeedEntry } from '@/lib/code-space/core';
import { SaveWorkflowPreview } from './SaveWorkflowPreview';

/**
 * A quiet "Save as workflow" under a finished run that used two or more helpers. It opens the preview of the run's steps,
 * where the person can rename steps and change their order, then save; the result says which /name to type. It stays out of
 * the way for any other run.
 */
export function SaveRunAsWorkflow({ projectRoot, runId, feed, busy }: { projectRoot: string; runId: string | undefined; feed: AgentRunFeedEntry[] | undefined; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const finishedHelpers = (feed ?? []).filter((entry) => entry.title.startsWith('Subagent completed')).length;
  if (busy || !runId || finishedHelpers < 2) return null;
  return (
    <div className="mt-2 max-w-full">
      {!open ? (
        <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-11 items-center rounded-md px-2 text-[13px] text-ink-300 underline-offset-2 hover:text-ink-100 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          Save as workflow
        </button>
      ) : (
        <SaveWorkflowPreview projectRoot={projectRoot} runId={runId} />
      )}
    </div>
  );
}
