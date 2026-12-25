'use client';

import { GitBranch } from 'lucide-react';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';

/**
 * Shown at the top of a branch: where it came from, a way back to that conversation, and a plain note
 * when the agent's earlier memory did not come across (its next reply then starts from the new message only).
 */
export function BranchBanner({
  forkedFrom,
  originAvailable,
  onOpenOrigin,
}: {
  forkedFrom: NonNullable<CodeSpaceAgentSession['forkedFrom']>;
  originAvailable: boolean;
  onOpenOrigin: () => void;
}) {
  return (
    <div role="note" className="min-w-0 rounded-lg border border-ink-700 bg-ink-850 px-3 py-2 font-sans text-[13px] leading-5 text-ink-300">
      <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        <GitBranch size={12} aria-hidden="true" className="shrink-0 text-ink-400" />
        <span>
          Branched from <span className="font-medium text-ink-200">{forkedFrom.title}</span>. Your project files were not changed.
        </span>
        {originAvailable ? (
          <button
            type="button"
            onClick={onOpenOrigin}
            className="rounded px-1 text-accent-cool underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cool"
          >
            Open the original
          </button>
        ) : (
          <span className="text-ink-400">The original conversation is no longer here.</span>
        )}
      </p>
      {!forkedFrom.carriedMemory && (
        <p className="mt-1 text-ink-400">
          The agent&apos;s earlier working memory could not be carried over, so its next reply starts from your new message only. The chat above is all here.
        </p>
      )}
    </div>
  );
}
