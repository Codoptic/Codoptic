'use client';

import { ChevronLeft, Folder, GitBranch, SquareTerminal } from 'lucide-react';
import { Segmented } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import type { Line } from '../connection';
import { LineState } from '../parts';
import type { ProjectView } from '../place';
import { useVisibleView, visibleStyle } from '../viewport';
import { FilesPane } from './FilesPane';
import { GitPane } from './GitPane';
import { TerminalPane } from './TerminalPane';

/** What every pane is given. A pane fills the space under the header and scrolls inside itself. */
export interface PaneProps { project: { id: string; name: string }; live: boolean; onSaid: (result: ActResult) => void }

const VIEWS = [
  { id: 'files', label: 'Files', icon: Folder },
  { id: 'git', label: 'Git', icon: GitBranch },
  { id: 'terminal', label: 'Terminal', icon: SquareTerminal },
] as const;

/** One project on the Mac, by hand: its files, its git and a terminal in its folder. */
export function ProjectScreen({ project, line, heardAt, onRetry, onView, onBack, onSaid }: { project: { id: string; name: string; view: ProjectView }; line: Line; heardAt: number | null; onRetry: () => void; onView: (view: ProjectView) => void; onBack: () => void; onSaid: (result: ActResult) => void }) {
  const view = useVisibleView();
  const pane: PaneProps = { project, live: line === 'live', onSaid };
  return (
    <div style={visibleStyle(view)} className="flex h-dvh flex-col bg-ink-950 pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <header className="shrink-0 border-b border-ink-700 pb-2 pl-1 pr-3 pt-[max(6px,env(safe-area-inset-top))]">
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Back" onClick={onBack} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-300 active:bg-ink-800"><ChevronLeft size={24} aria-hidden /></button>
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold text-ink-100">{project.name}</h1>
          <LineState line={line} heardAt={heardAt} onRetry={onRetry} />
        </div>
        <Segmented as="tabs" label="Project" value={project.view} options={VIEWS} onChange={onView} className="ml-2 [&_button]:min-h-11 [&_button]:flex-1 [&_span]:!not-sr-only" />
      </header>
      <main className="flex min-h-0 flex-1 flex-col pb-[env(safe-area-inset-bottom)]">
        {project.view === 'files' ? <FilesPane key={project.id} {...pane} /> : project.view === 'git' ? <GitPane key={project.id} {...pane} /> : <TerminalPane key={project.id} {...pane} />}
      </main>
    </div>
  );
}
