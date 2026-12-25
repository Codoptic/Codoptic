'use client';

import { useEffect, useState } from 'react';
import { BookOpenText, ChevronDown, SlidersHorizontal } from 'lucide-react';
import { DriftPanel } from '@/components/diagram/DriftPanel';
import { Segmented } from '@/components/ui';
import { readUiPreferences, writeUiPreference } from '@/lib/state/uiPreferences';
import { InspectorPanel } from './InspectorPanel';
import { InstructionPanel } from './InstructionPanel';

type View = 'properties' | 'instruction';

interface InspectorWorkspacePanelProps {
  /** Whether the "Check against code" section is open. The page sets it, so a toolbar action can reveal the section. */
  checkOpen: boolean;
  onCheckOpenChange: (open: boolean) => void;
}

/**
 * The details panel: one view at a time (Properties or Instruction), and a "Check against code" section that holds the drift
 * check. Export lives in the toolbar.
 */
export function InspectorWorkspacePanel({ checkOpen, onCheckOpenChange }: InspectorWorkspacePanelProps) {
  const [view, setView] = useState<View>('properties');

  useEffect(() => {
    const preferences = readUiPreferences();
    if (preferences.isInstructionVisible === true && preferences.isInspectorPropertiesVisible !== true) setView('instruction');
  }, []);

  const changeView = (next: View) => {
    setView(next);
    writeUiPreference('isInstructionVisible', next === 'instruction');
    writeUiPreference('isInspectorPropertiesVisible', next === 'properties');
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-ink-700 bg-ink-950/60 p-2">
        <Segmented
          as="tabs"
          label="Details view"
          value={view}
          onChange={changeView}
          className="flex-1"
          options={[
            { id: 'properties', label: 'Properties', icon: SlidersHorizontal },
            { id: 'instruction', label: 'Instruction', icon: BookOpenText },
          ]}
        />
      </div>

      <section className="shrink-0 border-b border-ink-700/80">
        <h3>
          <button
            type="button"
            aria-expanded={checkOpen}
            aria-controls="check-against-code"
            onClick={() => onCheckOpenChange(!checkOpen)}
            className="ui-row flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-medium text-ink-100 hover:bg-ink-800"
          >
            <ChevronDown size={16} aria-hidden className={`shrink-0 text-ink-400 transition-transform duration-150 ${checkOpen ? '' : '-rotate-90'}`} />
            Check against code
          </button>
        </h3>
        {/* Kept mounted while closed, so the last check's result is still there when the section opens again. */}
        <div id="check-against-code" hidden={!checkOpen} className="max-h-[50vh] overflow-y-auto px-3 pb-3">
          <DriftPanel />
        </div>
      </section>

      <div className="flex min-h-0 flex-1 flex-col">
        {view === 'properties' ? (
          <section className="min-h-0 flex-1 overflow-hidden">
            <InspectorPanel />
          </section>
        ) : (
          <section className="min-h-0 flex-1 overflow-hidden">
            <InstructionPanel />
          </section>
        )}
      </div>
    </div>
  );
}
