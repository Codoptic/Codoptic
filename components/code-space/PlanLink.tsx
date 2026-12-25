'use client';

import { FileText, Hammer, ListChecks } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, IconButton } from '@/components/ui';

interface PlanLinkProps {
  filePath?: string;
  disabled?: boolean;
  buildStatus?: 'available' | 'running' | 'completed' | 'failed';
  onView: (filePath: string) => void;
  onRun: (filePath: string) => void;
  /** Versions and comments, under the plan they belong to. */
  children?: ReactNode;
}

const TITLE = { available: 'The plan is ready', running: 'Building the plan', completed: 'The plan is built', failed: 'The build did not finish' } as const;

export function PlanLink({ filePath, disabled = false, buildStatus = 'available', onView, onRun, children }: PlanLinkProps) {
  if (!filePath) return null;
  return (
    <section aria-label="Plan" className="rounded-xl border border-ink-700 bg-ink-850 text-[13px]">
      <div className="flex min-h-12 items-center gap-2 px-3 py-1.5">
        <ListChecks size={16} aria-hidden className="shrink-0 text-warn" />
        <p className="min-w-0 flex-1 truncate font-semibold text-ink-100">{TITLE[buildStatus]}</p>
        <IconButton icon={FileText} label="Open the plan" tip="Open and edit" tone="change" onClick={() => onView(filePath)} />
        {buildStatus !== 'completed' && (
          <Button icon={Hammer} tone="go" filled busy={buildStatus === 'running'} disabled={disabled || buildStatus === 'running'} onClick={() => onRun(filePath)}>
            {buildStatus === 'failed' ? 'Build again' : 'Build it'}
          </Button>
        )}
      </div>
      {children}
    </section>
  );
}
