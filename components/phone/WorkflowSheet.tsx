'use client';

import { useEffect, useState } from 'react';
import { Button, Dialog } from '@/components/ui';
import { plainStepName } from '@/components/code-space/WorkflowRunCard';
import type { PhoneStepState, PhoneWorkflowView } from '@/lib/needsYou/workflowSteps';

const WORDS: Record<PhoneStepState, string> = {
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  skipped: 'Skipped',
  waiting: 'Waiting for your OK',
  pending: 'Not started',
};

/** One saved workflow run on the phone: each step and what it waits for, with a way on to its conversation. */
export function WorkflowSheet({ runId, onClose, onOpenConversation }: { runId: string; onClose: () => void; onOpenConversation: () => void }) {
  const [view, setView] = useState<PhoneWorkflowView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`/api/phone/workflow-runs?runId=${encodeURIComponent(runId)}`, { cache: 'no-store' })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as (PhoneWorkflowView & { ok?: boolean; reason?: string }) | null;
        if (!alive) return;
        if (res.ok && body?.ok) setView(body);
        else setProblem(body?.reason ?? 'Could not read this workflow just now.');
      })
      .catch(() => alive && setProblem('Could not read this workflow just now.'));
    return () => {
      alive = false;
    };
  }, [runId]);

  return (
    <Dialog title={view ? `Workflow /${view.workflow}` : 'Workflow'} description={view ? `${view.status === 'paused_limit' ? 'Paused by a model limit' : view.status[0]!.toUpperCase() + view.status.slice(1)}` : undefined} onClose={onClose} width={560}>
      <div className="space-y-4">
        {problem && <p role="alert" className="text-[15px] leading-6 text-ink-200">{problem}</p>}
        {!view && !problem && <p className="py-6 text-center text-[15px] text-ink-400">Loading</p>}
        {view && (
          <ol aria-label="Steps" className="space-y-2">
            {view.steps.map((step) => (
              <li key={step.id} className="flex flex-wrap items-baseline gap-x-3 rounded-xl border border-ink-700 bg-ink-900 px-3 py-2">
                <span className="text-[15px] font-medium text-ink-100">{plainStepName(step.id)}</span>
                <span className={`text-[13px] ${step.state === 'waiting' ? 'text-warn' : step.state === 'failed' ? 'text-danger' : 'text-ink-300'}`}>{WORDS[step.state]}</span>
                {step.detail && <span className="basis-full break-words text-[13px] leading-5 text-ink-400">{step.detail}</span>}
              </li>
            ))}
          </ol>
        )}
        <div className="flex justify-end">
          <Button onClick={onOpenConversation}>Open the conversation</Button>
        </div>
      </div>
    </Dialog>
  );
}
