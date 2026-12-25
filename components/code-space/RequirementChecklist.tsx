'use client';

import type { ImplementationContract, PlanRequirement } from '@/lib/code-space/core';

const STATUS_WORD: Record<PlanRequirement['status'], string> = {
  open: 'Open',
  met: 'Met',
  not_applicable: 'Not applicable',
};

interface RequirementChecklistProps {
  /** The run's requirement ledger (the coverage_updated event carries it). Renders nothing until there are requirements. */
  contract?: ImplementationContract | null;
}

export function RequirementChecklist({ contract }: RequirementChecklistProps) {
  if (!contract || contract.requirements.length === 0) return null;
  const done = contract.requirements.filter((item) => item.status !== 'open').length;
  const kind = contract.taskKind ? contract.taskKind.replace('_', ' ') : null;

  return (
    <section aria-label="Requirements" className="mb-3 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 font-sans">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[13px] font-semibold text-ink-400">Requirements</div>
        <div className="text-[13px] text-ink-400">
          {done} of {contract.requirements.length} done{kind ? `, ${kind}` : ''}
        </div>
      </div>
      <ol className="mt-2 grid gap-1.5">
        {contract.requirements.map((item) => (
          <li key={item.id} className="flex items-start gap-2 text-[13px] text-ink-200">
            <span className="w-7 shrink-0 font-mono text-ink-400">{item.id}</span>
            <span className="min-w-0 flex-1 break-words">
              {item.text}
              {item.reason ? <span className="block text-ink-400">{item.reason}</span> : null}
            </span>
            <span className="shrink-0 text-ink-400">{STATUS_WORD[item.status]}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
