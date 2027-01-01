'use client';

import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Activity, Bot, ChartNoAxesColumn, Clapperboard, Code2, Ellipsis, Moon, PenTool, Puzzle, Search, Settings2, Sun, Workflow } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import logo from '@/public/logo.png';
import { usePaletteOpener } from '@/components/command-palette/CommandPaletteProvider';
import { Menu, Tooltip } from '@/components/ui';
import { followSystemTheme, useDiagramStore, type Mode } from '@/lib/state/store';
import { NeedsYouButton } from '@/components/needs/NeedsYouButton';

/** Every page by name, for the command palette and links. The menu groups them into PLACES. */
export const MODES: Array<{ id: Mode; label: string; hint: string }> = [
  { id: 'code-space', label: 'Code', hint: 'Give the agent a task and review its work' },
  { id: 'editor', label: 'Diagrams', hint: 'Open and edit diagrams' },
  { id: 'agent', label: 'Diagram from a repository', hint: 'A repository as one diagram' },
  { id: 'multi-layer', label: 'Layered diagrams from a repository', hint: 'A repository as a set of linked layers' },
  { id: 'custom-prompt', label: 'Diagram from an idea', hint: 'Describe it, answer a few questions, get a diagram' },
  { id: 'runs', label: 'Runs', hint: 'Runs, research, reviews, comparisons and schedules' },
  { id: 'tic', label: 'Tic', hint: 'Your personal assistant: conversation, tasks, routines and memory' },
  { id: 'design', label: 'Codesign', hint: 'Boards, slides and documents, designed by hand or in chat' },
  { id: 'costudio', label: 'Costudio', hint: 'Films from one sentence: a storyboard, a draft to play, and export' },
  { id: 'analytics', label: 'Analytics', hint: 'Tokens by day, model and kind, in pictures and a table' },
  { id: 'plugins', label: 'Plugins', hint: 'Find, connect and manage outside apps for Code and Tic' },
  { id: 'settings', label: 'Settings', hint: 'Models and keys, alerts and health' },
];

export const MODE_ROUTES: Record<Mode, string> = {
  editor: '/diagram',
  'code-space': '/code',
  agent: '/single',
  'multi-layer': '/multi',
  'custom-prompt': '/plan',
  runs: '/runs',
  tic: '/tic',
  analytics: '/analytics',
  design: '/codesign',
  costudio: '/costudio',
  settings: '/settings',
  plugins: '/plugins',
};

/** The places. The three ways to make a diagram belong to Diagrams, so it stays lit on their pages. */
const PLACES: Array<{ id: Mode; label: string; hint: string; icon: LucideIcon; covers: Mode[] }> = [
  { id: 'code-space', label: 'Code', hint: 'Give the agent a task and review its work', icon: Code2, covers: ['code-space'] },
  { id: 'editor', label: 'Diagrams', hint: 'Draw, generate and edit diagrams', icon: Workflow, covers: ['editor', 'agent', 'multi-layer', 'custom-prompt'] },
  { id: 'runs', label: 'Runs', hint: 'Runs, research, reviews, comparisons and schedules', icon: Activity, covers: ['runs'] },
  { id: 'tic', label: 'Tic', hint: 'Your personal assistant: conversation, tasks, routines and memory', icon: Bot, covers: ['tic'] },
  { id: 'design', label: 'Codesign', hint: 'Boards, slides and documents, designed by hand or in chat', icon: PenTool, covers: ['design'] },
  { id: 'costudio', label: 'Costudio', hint: 'Films from one sentence: a storyboard, a draft to play, and export', icon: Clapperboard, covers: ['costudio'] },
  { id: 'analytics', label: 'Analytics', hint: 'Tokens by day, model and kind, in pictures and a table', icon: ChartNoAxesColumn, covers: ['analytics'] },
  { id: 'plugins', label: 'Plugins', hint: 'Find, connect and manage outside apps for Code and Tic', icon: Puzzle, covers: ['plugins'] },
  { id: 'settings', label: 'Settings', hint: 'Models and keys, alerts and health', icon: Settings2, covers: ['settings'] },
];

/** On a phone these two are under More, so the other places keep room for a finger. */
const UNDER_MORE: Mode[] = ['design', 'costudio', 'analytics', 'plugins', 'settings'];

const ITEM = 'flex min-w-0 shrink-0 flex-col items-center justify-center gap-0.5 whitespace-nowrap rounded-lg px-0.5 text-xs leading-[18px] transition-colors duration-150 md:text-[13px]';

/** Where you are and the other places: a rail on the left, or a bar along the bottom edge of a phone. */
export function ModeToggle() {
  const mode = useDiagramStore((s) => s.mode);
  const setMode = useDiagramStore((s) => s.setMode);
  const theme = useDiagramStore((s) => s.theme);
  const setTheme = useDiagramStore((s) => s.setTheme);
  const openPalette = usePaletteOpener();
  const pathname = usePathname();
  const router = useRouter();
  const next = theme === 'light' ? 'dark' : 'light';
  const ThemeIcon = next === 'light' ? Sun : Moon;
  // Read after mount, so the server's first render and the browser's agree.
  const [searchKey, setSearchKey] = useState('Ctrl+K');
  useEffect(() => {
    if (/Mac|iPhone|iPad|iPod/.test(navigator.platform)) setSearchKey('⌘K');
  }, []);
  useEffect(() => followSystemTheme(), []);

  const go = (id: Mode) => {
    setMode(id);
    const href = MODE_ROUTES[id];
    if (pathname !== href) router.push(href);
  };

  // The address says where you are; the stored mode catches up a moment later.
  // Needs you has its own entry in this menu, so its page lights that entry and no place.
  const onNeeds = pathname === '/needs-you';
  const here = Object.values(MODE_ROUTES).find((route) => pathname === route || pathname.startsWith(`${route}/`));
  const isActive = (place: (typeof PLACES)[number]) => !onNeeds && (here ? place.covers.some((id) => MODE_ROUTES[id] === here) : place.covers.includes(mode));
  const hidden = PLACES.filter((place) => UNDER_MORE.includes(place.id));

  return (
    <nav
      aria-label="Main"
      className="z-30 flex shrink-0 items-stretch gap-1 border-t border-ink-700 bg-ink-900 px-2 pt-1 [padding-bottom:max(4px,env(safe-area-inset-bottom))] md:w-[76px] md:flex-col md:border-r md:border-t-0 md:p-1.5 print:hidden"
    >
      <Link href="/" aria-label="Codoptic home" className="mb-2 hidden h-12 items-center justify-center rounded-lg md:flex">
        <Image alt="" src={logo} className="h-8 w-8 rounded-md bg-black object-contain" priority />
      </Link>
      {PLACES.map((place) => {
        const active = isActive(place);
        return (
          <Tooltip key={place.id} text={place.hint} side="right" className={UNDER_MORE.includes(place.id) ? 'hidden md:flex md:flex-none' : 'flex-1 md:flex-none'}>
            <button
              type="button"
              onClick={() => go(place.id)}
              aria-current={active ? 'page' : undefined}
              className={`${ITEM} h-12 w-full md:h-[52px] ${active ? 'bg-accent/15 font-semibold text-accent' : 'text-ink-400 hover:bg-ink-800 hover:text-ink-100'}`}
            >
              <place.icon size={20} strokeWidth={1.8} aria-hidden />
              {place.label}
            </button>
          </Tooltip>
        );
      })}
      <NeedsYouButton active={onNeeds} />
      <div className="hidden flex-col gap-1 md:mt-auto md:flex">
        <Tooltip text="Search actions, files and conversations" shortcut={searchKey} side="right">
          <button type="button" onClick={() => openPalette?.()} disabled={!openPalette} aria-keyshortcuts="Control+K Meta+K" className={`${ITEM} h-[52px] w-full text-ink-400 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-40`}>
            <Search size={20} strokeWidth={1.8} aria-hidden />
            Search
          </button>
        </Tooltip>
        <Tooltip text={`Use the ${next} theme`} side="right">
          <button type="button" onClick={() => setTheme(next)} aria-label={`Use the ${next} theme`} className={`${ITEM} h-11 w-full text-ink-400 hover:bg-ink-800 hover:text-ink-100`}>
            <ThemeIcon size={20} strokeWidth={1.8} aria-hidden />
          </button>
        </Tooltip>
      </div>
      <div className="flex flex-1 md:hidden">
        <Menu
          label="More"
          side="top"
          items={[
            ...hidden.map((place) => ({ id: place.id, label: place.label, hint: place.hint, icon: place.icon, onSelect: () => go(place.id) })),
            { id: 'search', label: 'Search actions', hint: 'Pages, files and conversations', icon: Search, tone: 'go', disabled: !openPalette, onSelect: () => openPalette?.() },
            { id: 'theme', label: `Use the ${next} theme`, icon: ThemeIcon, onSelect: () => setTheme(next) },
          ]}
          trigger={(props) => (
            <button {...props} type="button" className={`${ITEM} h-12 w-full ${hidden.some(isActive) ? 'bg-accent/15 font-semibold text-accent' : 'text-ink-400'}`}>
              <Ellipsis size={20} strokeWidth={1.8} aria-hidden />
              More
            </button>
          )}
        />
      </div>
    </nav>
  );
}
