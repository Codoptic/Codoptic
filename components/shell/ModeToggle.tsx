'use client';

import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Activity, Bot, Code2, GalleryVerticalEnd, Layers3, Moon, Settings2, Sparkles, Sun } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import logo from '@/public/logo.png';
import { useDiagramStore, type Mode } from '@/lib/state/store';

export const MODES: Array<{ id: Mode; label: string; hint: string; icon: LucideIcon }> = [
  { id: 'code-space', label: 'Code', hint: 'Code Space: the agentic coding workspace', icon: GalleryVerticalEnd },
  { id: 'editor', label: 'Diagrams', hint: 'Diagram editor: text to diagram', icon: Code2 },
  { id: 'agent', label: 'Layer', hint: 'Single Layer: a repository as one diagram', icon: Bot },
  { id: 'multi-layer', label: 'Layers', hint: 'Multi Layer: a repository as layered diagrams', icon: Layers3 },
  { id: 'custom-prompt', label: 'Plan', hint: 'App Planner: describe, answer, get a diagram', icon: Sparkles },
  { id: 'runs', label: 'Runs', hint: 'Runs, reviews and model comparisons', icon: Activity },
  { id: 'settings', label: 'Settings', hint: 'Settings: how runs reach you', icon: Settings2 },
];

export const MODE_ROUTES: Record<Mode, string> = {
  editor: '/diagram',
  'code-space': '/code',
  agent: '/single',
  'multi-layer': '/multi',
  'custom-prompt': '/plan',
  runs: '/runs',
  settings: '/settings',
};

/** The app's side rail: where you are, the other places, and the light or dark switch. Every place is named at any width. */
export function ModeToggle() {
  const mode = useDiagramStore((s) => s.mode);
  const setMode = useDiagramStore((s) => s.setMode);
  const theme = useDiagramStore((s) => s.theme);
  const setTheme = useDiagramStore((s) => s.setTheme);
  const pathname = usePathname();
  const router = useRouter();
  const next = theme === 'light' ? 'dark' : 'light';
  const row = 'flex min-h-12 w-full shrink-0 flex-col items-center justify-center gap-1 rounded-md px-0.5 text-[13px] leading-tight min-[1280px]:h-11 min-[1280px]:min-h-11 min-[1280px]:flex-row min-[1280px]:justify-start min-[1280px]:gap-3 min-[1280px]:px-3 min-[1280px]:text-sm';

  return (
    <nav aria-label="Main" className="flex w-[72px] shrink-0 flex-col gap-1 overflow-y-auto border-r border-ink-700 bg-ink-900 p-1 min-[1280px]:p-2 min-[1280px]:w-[210px]">
      <Link href="/" aria-label="Codoptic home" className={`${row} mb-3 h-12`}>
        <Image alt="" src={logo} className="h-8 w-8 shrink-0 rounded-md bg-black object-contain" priority />
        <span className="hidden text-base font-bold text-ink-100 min-[1280px]:inline">Codoptic</span>
      </Link>
      {MODES.map((m) => {
        const active = mode === m.id;
        const Icon = m.icon;
        return (
          <button
            key={m.id}
            type="button"
            onClick={() => {
              setMode(m.id);
              const href = MODE_ROUTES[m.id];
              if (pathname !== href) router.push(href);
            }}
            className={`${row} ${active ? 'bg-accent/15 font-semibold text-accent' : 'text-ink-300 hover:bg-ink-800 hover:text-ink-100'}`}
            aria-current={active ? 'page' : undefined}
            aria-label={m.label}
            title={m.hint}
          >
            <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
            <span>{m.label}</span>
          </button>
        );
      })}
      <button type="button" onClick={() => setTheme(next)} className={`${row} mt-auto text-ink-400 hover:bg-ink-800 hover:text-ink-100`} aria-label={`Use the ${next} theme`} title={`Use the ${next} theme`}>
        {next === 'light' ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
        <span>{next === 'light' ? 'Light' : 'Dark'}<span className="hidden min-[1280px]:inline"> theme</span></span>
      </button>
    </nav>
  );
}
