'use client';

import { Circle, CircleCheck, CircleHelp, CircleMinus, ListChecks, type LucideIcon } from 'lucide-react';
import type { ImplementationContract, PlanRequirement } from '@/lib/code-space/core';
import { RunFold } from './RunFold';

const STATUS: Record<PlanRequirement['status'], { word: string; icon: LucideIcon; tone: string }> = {
  open: { word: 'Not shown yet', icon: Circle, tone: 'text-ink-400' },
  met: { word: 'Shown to work', icon: CircleCheck, tone: 'text-accent-cool' },
  unchecked: { word: 'Not checked', icon: CircleHelp, tone: 'text-warn' },
  not_applicable: { word: 'Does not apply', icon: CircleMinus, tone: 'text-ink-400' },
};

/** What the run must deliver, and what has been shown to work. Nothing until there are requirements. */
export function RequirementChecklist({ contract }: { contract?: ImplementationContract | null }) {
  // Conversations saved before requirements were tracked have none of these states, and nothing true can be said about them.
  const requirements = (contract?.requirements ?? []).filter((item) => item.status in STATUS);
  if (!requirements.length) return null;
  const applies = requirements.filter((item) => item.status !== 'not_applicable');
  const met = applies.filter((item) => item.status === 'met').length;
  const next = applies.find((item) => item.status === 'open');
  const unchecked = applies.filter((item) => item.status === 'unchecked').length;
  const note = next ? `Next: ${next.text}` : unchecked ? `${unchecked} not checked in this run` : applies.length ? 'All shown to work' : 'None apply to this change';
  return (
    <RunFold icon={ListChecks} tone={next ? 'text-accent' : unchecked ? 'text-warn' : 'text-accent-cool'} title={applies.length ? `${met} of ${applies.length} requirements shown to work` : 'Requirements'} note={met === applies.length && applies.length ? undefined : note}>
      <ul>
        {requirements.map((item) => {
          const { word, icon: Icon, tone } = STATUS[item.status];
          return (
            <li key={item.id} className="flex items-start gap-2 border-t border-ink-700 py-2 first:border-0">
              <Icon size={16} role="img" aria-label={word} className={`mt-0.5 shrink-0 ${tone}`} />
              <span className="min-w-0 break-words">
                {item.text}
                {item.reason ? <span className="block text-ink-400">{item.reason}</span> : null}
              </span>
            </li>
          );
        })}
      </ul>
    </RunFold>
  );
}
