'use client';

import { ArrowLeft, FileDiff, Info, FolderTree, Layers, Maximize2, Minimize2, MonitorPlay, PanelLeftOpen, PanelRightClose, SquareTerminal } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { IconButton, Segmented } from '@/components/ui';

export type WorkTab = 'changes' | 'files' | 'terminal' | 'screen' | 'tasks' | 'details';

/** Wide enough for the file list and the editor side by side. */
const SIDE_BY_SIDE = 640;

/** What the agent is working on: its changes, the project's files and the terminal, one at a time. */
export function WorkPanel({
  tab,
  onTab,
  changeCount,
  taskCount,
  expanded,
  fullScreen,
  onExpand,
  onClose,
  changes,
  tree,
  editor,
  hasOpenFile,
  openedCount,
  terminal,
  tasks,
  screen,
  details,
}: {
  tab: WorkTab;
  onTab: (tab: WorkTab) => void;
  changeCount: number;
  /** Tasks working in the background now. */
  taskCount: number;
  expanded: boolean;
  /** On a phone the panel is the whole page, so it has a way back and nothing to expand. */
  fullScreen: boolean;
  onExpand: () => void;
  onClose: () => void;
  changes: ReactNode;
  tree: ReactNode;
  editor: ReactNode;
  hasOpenFile: boolean;
  /** Goes up each time a file is opened, the current one included. */
  openedCount: number;
  terminal: ReactNode;
  tasks: ReactNode;
  /** What the agent has on screen, live. Mounted only while it shows, because it streams. */
  screen: ReactNode;
  details: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  const [listOpen, setListOpen] = useState(true);
  useEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(([entry]) => setWide(entry!.contentRect.width >= SIDE_BY_SIDE));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);
  const showList = !hasOpenFile || (wide && listOpen);
  // In a narrow panel the list gives way to the open file; this brings it back until another file is chosen.
  const [browsing, setBrowsing] = useState(false);
  useEffect(() => setBrowsing(false), [openedCount]);

  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col bg-ink-900">
      <div className="ui-fit flex h-12 shrink-0 items-center gap-1 border-b border-ink-700 px-1.5">
        {fullScreen && <IconButton icon={ArrowLeft} label="Back to the conversation" side="bottom" onClick={onClose} />}
        <Segmented
          as="tabs"
          label="Work"
          value={tab}
          onChange={onTab}
          className="ui-fit-many min-w-0 flex-1 [scrollbar-width:none]"
          options={[
            { id: 'changes', label: 'Changes', icon: FileDiff, count: changeCount },
            { id: 'files', label: 'Files', icon: FolderTree },
            { id: 'terminal', label: 'Terminal', icon: SquareTerminal },
            { id: 'tasks', label: 'Tasks', icon: Layers, count: taskCount },
            { id: 'screen', label: 'Screen', icon: MonitorPlay },
            { id: 'details', label: 'Details', icon: Info },
          ]}
        />
        {!fullScreen && <IconButton icon={expanded ? Minimize2 : Maximize2} label={expanded ? 'Back beside the conversation' : 'Use the whole width'} side="bottom" onClick={onExpand} />}
        {!fullScreen && <IconButton icon={PanelRightClose} label="Hide this panel" shortcut="⌘I" side="bottom" onClick={onClose} />}
      </div>
      {tab === 'changes' && changes}
      {tab === 'tasks' && tasks}
      {tab === 'screen' && screen}
      {tab === 'details' && details}
      {/* Kept mounted, so the editor keeps its place and the terminal its session while another tab shows. */}
      <div className={`min-h-0 flex-1 ${tab === 'files' ? 'flex' : 'hidden'}`}>
        {(showList || browsing) && <div className={`flex min-h-0 flex-col ${wide && hasOpenFile ? 'w-60 shrink-0 border-r border-ink-700' : 'flex-1'}`}>{tree}</div>}
        <div className={`min-h-0 min-w-0 flex-1 flex-col ${hasOpenFile && (wide || !browsing) ? 'flex' : 'hidden'}`}>
          <div className="flex shrink-0 items-center border-b border-ink-700 px-1.5 py-1">
            <IconButton
              icon={wide ? FolderTree : PanelLeftOpen}
              label={wide ? (listOpen ? 'Hide the file list' : 'Show the file list') : 'Show the file list'}
              size="sm"
              side="bottom"
              onClick={() => (wide ? setListOpen(!listOpen) : setBrowsing(true))}
            />
          </div>
          {editor}
        </div>
      </div>
      <div className={`min-h-0 flex-1 flex-col ${tab === 'terminal' ? 'flex' : 'hidden'}`}>{terminal}</div>
    </div>
  );
}
