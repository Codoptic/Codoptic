'use client';

import { useState } from 'react';
import { MissionSections } from '@/components/mission/MissionSections';
import { Dialog } from '@/components/ui';
import { closedLine, pointCounts } from '@/lib/code-space/client/missionFacts';
import type { MissionView } from '@/lib/code-space/runtime/goalStore';

/**
 * The goal's mission on the phone: one line and a thin bar in the goal card, and the same sections in a sheet from the bottom.
 * Every target is at least 44px.
 */
export function GoalMission({ mission, worked, doing }: { mission: MissionView; worked: string; doing: string }) {
  const [sheet, setSheet] = useState(false);
  const { shown, total } = pointCounts(mission);
  const line = closedLine(mission, worked, doing);
  return (
    <div className="space-y-1.5 pl-6">
      <button type="button" aria-haspopup="dialog" onClick={() => setSheet(true)} className="flex min-h-11 w-full items-center text-left text-sm leading-5 text-ink-200 active:bg-ink-800">
        <span className="min-w-0 flex-1 truncate tabular-nums">{line}</span>
      </button>
      <div role="progressbar" aria-label="Points shown" aria-valuemin={0} aria-valuemax={total} aria-valuenow={shown} aria-valuetext={`${shown} of ${total} shown`} className="h-1 overflow-hidden rounded-full bg-ink-700">
        <span className="block h-full rounded-full bg-accent-cool transition-[width] duration-300" style={{ width: total ? `${(shown / total) * 100}%` : '0%' }} />
      </div>
      {sheet && (
        <Dialog title="Mission" onClose={() => setSheet(false)}>
          <MissionSections mission={mission} />
        </Dialog>
      )}
    </div>
  );
}
