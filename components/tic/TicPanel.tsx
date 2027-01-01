'use client';

import { useEffect, useState } from 'react';
import { Dialog, Segmented } from '@/components/ui';
import { ActivityPanel } from './ActivityPanel';
import { AgentsPanel } from './AgentsPanel';
import { ConnectionsPanel } from './ConnectionsPanel';
import { MemoryPanel } from './MemoryPanel';
import { UndoNotice } from '@/components/ui/UndoNotice';
import { SkillsPanel } from './SkillsPanel';
import { RoutinesPanel } from './RoutinesPanel';
import { WatchingPanel } from './WatchingPanel';
import { RulesPanel } from './RulesPanel';
import { SettingsPanel } from './SettingsPanel';
import { TasksPanel } from './TasksPanel';
import { UsagePanel } from './UsagePanel';
import type { Act } from './shared';
import type { PanelTab } from './Header';
import { TabsRow } from './TabsRow';
import { JobsPanel } from './JobsPanel';
import type { TicView } from '@/lib/tic/service';
import type { LiveTurn } from './liveTypes';

const PANELS: ReadonlyArray<{ id: PanelTab; label: string }> = [
  { id: 'tasks', label: 'Tasks' },
  { id: 'jobs', label: 'Jobs' },
  { id: 'routines', label: 'Routines' },
  { id: 'watching', label: 'Watching' },
  { id: 'agents', label: 'Agents' },
  { id: 'memory', label: 'Memory' },
  { id: 'skills', label: 'Skills' },
  { id: 'usage', label: 'Usage' },
  { id: 'settings', label: 'Settings' },
  { id: 'activity', label: 'Activity' },
];

export interface TicPanelProps {
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  /** Puts text in Tic's message box for the person to finish. Nothing is sent. */
  onWrite?: (text: string) => void;
  onClose: () => void;
  view: TicView;
  /** The run going on now, as the screen follows it. */
  working: LiveTurn | null;
  live: boolean;
  act: Act;
  onNewTic: () => void;
  /** True on the Mac page, where Telegram, email, Google and the model are set up. */
  mac: boolean;
  /** Downloads the memories and the current conversation as a Markdown file. */
  onExport: () => void;
  /** Opens "Show Tic how": the person does a task once while Tic watches one tab. */
  onShowHow: () => void;
  /** Puts an example in the chat box, for the Watching list's empty state. */
  onExample?: (text: string) => void;
}

/** Tasks, routines, memory and settings for one Tic. A dialog: a centred one on a wide screen, a sheet on a phone. */
export function TicPanel({ tab, onTab, onWrite, onClose, view, working, live, act, onNewTic, mac, onExport, onShowHow }: TicPanelProps) {
  const tic = view.tic;
  // The clock the panel reads, kept in state so it is not read during render; it is refreshed every 30 seconds.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const open = view.tasks.filter((task) => task.status !== 'done').length;
  return (
    <Dialog title={tic.name} description={`What ${tic.name} keeps for you.`} onClose={onClose} width={640}>
      <div className="space-y-5">
        <TabsRow>
          <Segmented
            as="tabs"
            label={`${tic.name}'s places`}
            value={tab}
            options={PANELS.map((item) => (item.id === 'tasks' && open > 0 ? { ...item, count: open } : item))}
            onChange={onTab}
            className="w-full"
          />
        </TabsRow>
        <UndoNotice undo={view.memoryUndo} onUndo={(token) => void act({ do: 'memory.undo', tic: tic.id, token })} />
        {tab === 'tasks' && <TasksPanel tic={tic} tasks={view.tasks} live={live} act={act} />}
        {tab === 'jobs' && <JobsPanel tic={tic} jobs={view.jobs} live={live} act={act} />}
        {tab === 'routines' && <RoutinesPanel tic={tic} routines={view.routines} watches={view.watches} history={view.history} channels={view.channels} research={view.settings.research ?? null} briefPreferences={view.briefPreferences} live={live} act={act} />}
        {tab === 'watching' && <WatchingPanel tic={tic} view={view.watching} now={now} live={live} act={act} onExample={(text) => onWrite?.(text)} />}
        {tab === 'agents' && <AgentsPanel ticId={tic.id} agents={view.agents} jobs={view.jobs} connections={view.connections} live={live} act={act} onWrite={(text) => onWrite?.(text)} />}
        {tab === 'memory' && <MemoryPanel tic={tic} memory={view.memory} live={live} act={act} onExport={onExport} />}
        {tab === 'skills' && <SkillsPanel tic={tic} skills={view.skills} live={live} act={act} onShowHow={onShowHow} />}
        {tab === 'usage' && <UsagePanel usage={view.usage} />}
        {tab === 'activity' && <ActivityPanel rows={view.activity} now={now} live={working} queued={view.queued} approvals={view.approvals} recent={view.recent} />}
        {tab === 'settings' && (
          <>
            <SettingsPanel tic={tic} settings={view.settings} live={live} act={act} onNewTic={onNewTic} />
            <RulesPanel tic={tic} policy={view.policy} remembered={view.rules} toolNames={view.toolNames} live={live} act={act} />
            <ConnectionsPanel tic={tic} settings={view.settings} mac={mac} live={live} act={act} />
          </>
        )}
      </div>
    </Dialog>
  );
}
