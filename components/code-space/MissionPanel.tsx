'use client';

import { ChevronDown, FileText } from 'lucide-react';
import { useId, useState } from 'react';
import { MissionSections } from '@/components/mission/MissionSections';
import { IconButton } from '@/components/ui';
import { closedLine, pointCounts } from '@/lib/code-space/client/missionFacts';
import { formatDuration, GOAL_STATUS_TEXT, type RunGoal } from '@/lib/code-space/runInfo';

/**
 * The mission under a goal, in the run header: one line closed, every section open. It shows nothing for a goal without a mission.
 * The points still to show sit in front, so a long mission reads from the top.
 */
export function MissionPanel({ goal, onOpenFile }: { goal: RunGoal; onOpenFile?: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  const mission = goal.mission;
  if (!mission) return null;
  const { shown, total } = pointCounts(mission);
  const doing = goal.note ?? GOAL_STATUS_TEXT[goal.status];
  const line = closedLine(mission, formatDuration(goal.usedMs), doing);

  return (
    <div className="space-y-1.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => setOpen((value) => !value)}
        className="ui-target flex min-h-11 w-full items-center gap-2 text-left text-[13px] leading-5 text-ink-200 hover:text-ink-100"
      >
        <span className="min-w-0 flex-1 truncate tabular-nums" title={line}>{line}</span>
        <ChevronDown size={16} aria-hidden className={`shrink-0 text-ink-400 transition-transform ${open ? 'rotate-180' : ''}`} />
        <span className="sr-only">{open ? 'Hide the mission' : 'Show the mission'}</span>
      </button>
      <div role="progressbar" aria-label="Points shown" aria-valuemin={0} aria-valuemax={total} aria-valuenow={shown} aria-valuetext={`${shown} of ${total} shown`} className="h-1 overflow-hidden rounded-full bg-ink-700">
        <span className="block h-full rounded-full bg-accent-cool transition-[width] duration-300" style={{ width: total ? `${(shown / total) * 100}%` : '0%' }} />
      </div>
      {open && (
        <div id={regionId} className="space-y-4 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            {mission.file && onOpenFile ? (
              <IconButton icon={FileText} tone="go" label="Open the mission document" tip="Open the mission document" onClick={() => onOpenFile(mission.file!)} />
            ) : (
              <p className="text-[13px] leading-5 text-ink-400">The mission is not in the project folder, so there is no document to open.</p>
            )}
            {mission.file ? <code className="min-w-0 break-all font-mono text-[13px] text-ink-400">{mission.file}</code> : null}
          </div>
          <MissionSections mission={mission} />
        </div>
      )}
    </div>
  );
}
