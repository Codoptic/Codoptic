'use client';

import { AudioLines, Bot, Brain, BookOpen, CalendarClock, ChevronDown, Ellipsis, Eye, Gauge, History, ListChecks, Layers, Pause, Play, Plus, SlidersHorizontal, SquarePen } from 'lucide-react';
import { IconButton, Menu } from '@/components/ui';
import type { TicProfile } from '@/lib/tic/types';
import { Face, type FaceLook, type FaceState } from './Face';
import { COLOURS } from './labels';

export type PanelTab = 'tasks' | 'jobs' | 'routines' | 'watching' | 'agents' | 'memory' | 'skills' | 'usage' | 'settings' | 'activity';

const PANELS: ReadonlyArray<{ id: PanelTab; label: string; icon: typeof ListChecks }> = [
  { id: 'tasks', label: 'Tasks', icon: ListChecks },
  { id: 'jobs', label: 'Jobs', icon: Layers },
  { id: 'routines', label: 'Routines', icon: CalendarClock },
  { id: 'watching', label: 'Watching', icon: Eye },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'skills', label: 'Skills', icon: BookOpen },
  { id: 'usage', label: 'Usage', icon: Gauge },
  { id: 'settings', label: 'Settings', icon: SlidersHorizontal },
];

export interface HeaderProps {
  tic: TicProfile;
  tics: TicProfile[];
  onPick: (id: string) => void;
  onNew: () => void;
  onPanel: (tab: PanelTab) => void;
  onTalk: () => void;
  onHistory: () => void;
  /** Starts a new conversation. Off while the Tic is working. */
  onFresh: () => void;
  busy: boolean;
  paused: boolean;
  /** Pauses the Tic, or resumes it when paused. */
  onPause: () => void;
  /** False while the Mac cannot be reached: the pause button says why it is off. */
  live: boolean;
  face: FaceState;
  look: FaceLook;
  /** A few words under the name: what Tic is doing now. */
  status: string;
}

/** The Tic's face and name, a switcher when there are several, then talk, new chat, history and a menu for the rest. */
export function Header({ tic, tics, onPick, onNew, onPanel, onTalk, onHistory, onFresh, busy, paused, onPause, live, face, look, status }: HeaderProps) {
  const name = (
    <span className="flex min-w-0 items-center gap-2">
      <Face state={face} colour={COLOURS[tic.colour].hex} look={look} size={28} decorative />
      <span className="flex min-w-0 flex-col">
        <span className="min-w-0 truncate text-[18px] font-semibold leading-6 text-ink-100">{tic.name}</span>
        <span className="min-w-0 truncate text-[13px] leading-5 text-ink-300">{status}</span>
      </span>
    </span>
  );
  return (
    <header className="flex shrink-0 items-center gap-2 border-b border-ink-700 py-2 pl-4 pr-2">
      {tics.length > 1 ? (
        <Menu
          label="Switch Tic"
          width={240}
          align="start"
          items={[
            ...tics.map((item) => ({ id: item.id, label: item.name, hint: COLOURS[item.colour].word, checked: item.id === tic.id, onSelect: () => onPick(item.id) })),
            { id: 'new', label: 'New Tic', icon: Plus, separated: true, onSelect: onNew },
          ]}
          trigger={(props) => (
            <button {...props} type="button" aria-label={`${tic.name}. Switch Tic`} className="ui-target flex min-h-11 min-w-0 flex-1 items-center gap-1 rounded-lg text-left">
              {name}
              <ChevronDown size={18} aria-hidden className="shrink-0 text-ink-400" />
            </button>
          )}
        />
      ) : (
        <div className="flex min-h-11 min-w-0 flex-1 items-center">{name}</div>
      )}
      <div className="flex shrink-0 items-center">
        <IconButton icon={AudioLines} label="Talk" tip={!live ? 'Your Mac is not reachable' : paused ? 'Resume Tic to talk' : 'Talk'} tone="go" disabled={!live || paused} className="!h-11 !w-11 shrink-0" onClick={onTalk} />
        <IconButton icon={SquarePen} label="New chat" tip="New chat" disabled={busy} className="!h-11 !w-11 shrink-0" onClick={onFresh} />
        <IconButton icon={History} label="History" tip="History" className="!h-11 !w-11 shrink-0" onClick={onHistory} />
        <Menu
          label="Tic menu"
          width={240}
          items={[
            ...PANELS.map(({ id, label, icon }) => ({ id, label, icon, onSelect: () => onPanel(id) })),
            { id: 'pause', label: paused ? 'Resume Tic' : 'Pause Tic', icon: paused ? Play : Pause, separated: true, disabled: !live, onSelect: onPause },
          ]}
          trigger={(props) => (
            <button {...props} type="button" aria-label="Tic menu" title="Tic menu" className="ui-target flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-300">
              <Ellipsis size={20} aria-hidden />
            </button>
          )}
        />
      </div>
    </header>
  );
}
