'use client';

import { BellRing, Blocks, CalendarClock, ChartNoAxesColumn, ChevronLeft, ChevronRight, Cpu, Gauge, HeartPulse, KeyRound, Puzzle, Sparkles } from 'lucide-react';
import { PhonePluginsPage } from '@/components/plugins/PhonePlugins';
import { AnalyticsView } from '@/components/analytics/AnalyticsView';
import type { ActResult } from '@/lib/remote/types';
import type { Line } from '../connection';
import { LineState } from '../parts';
import type { SettingsPage } from '../place';
import { useVisibleView, visibleStyle } from '../viewport';
import { AgentsPage } from './AgentsPage';
import { AlertsPage } from './AlertsPage';
import { BudgetsPage } from './BudgetsPage';
import { HealthPage } from './HealthPage';
import { KeysPage } from './KeysPage';
import { ModelsPage } from './ModelsPage';
import { SchedulesPage } from './SchedulesPage';
import { ToolsPage } from './ToolsPage';

export interface PageProps { live: boolean; onSaid: (result: ActResult) => void }

const UsagePage = () => <AnalyticsView endpoint="/api/phone/analytics/usage" budgetsEndpoint="/api/phone/analytics/budgets" sourcesEndpoint="/api/phone/analytics/sources" phone />;

const PAGES = [
  { id: 'models', label: 'Models', hint: 'Default model and thinking', icon: Cpu, page: ModelsPage },
  { id: 'agents', label: 'Agents', hint: 'Other coding agents and their plans', icon: Sparkles, page: AgentsPage },
  { id: 'analytics', label: 'Analytics', hint: 'What you and your agents used', icon: ChartNoAxesColumn, page: UsagePage },
  { id: 'keys', label: 'API keys', hint: 'Providers and search', icon: KeyRound, page: KeysPage },
  { id: 'budgets', label: 'Budgets', hint: 'Token limits per day, week and month', icon: Gauge, page: BudgetsPage },
  { id: 'alerts', label: 'Alerts', hint: 'Email and ntfy', icon: BellRing, page: AlertsPage },
  { id: 'schedules', label: 'Schedules', hint: 'Work that starts by itself', icon: CalendarClock, page: SchedulesPage },
  { id: 'tools', label: 'Skills and tools', hint: 'Skills, plugins and tool servers', icon: Blocks, page: ToolsPage },
  { id: 'health', label: 'Health', hint: 'Checks, and what to do about each', icon: HeartPulse, page: HealthPage },
  { id: 'plugins', label: 'Plugins', hint: 'Outside apps that Code and Tic can use', icon: Puzzle, page: PhonePluginsPage },
] as const;

/** The list of settings pages, for More. Analytics is not a setting: More gives it its own place at the top. */
export function SettingsLinks({ onOpen }: { onOpen: (page: SettingsPage) => void }) {
  return (
    <nav aria-label="Settings" className="divide-y divide-ink-700 rounded-2xl border border-ink-700">
      {PAGES.filter(({ id }) => id !== 'analytics').map(({ id, label, hint, icon: Icon }) => (
        <button key={id} type="button" onClick={() => onOpen(id)} className="flex min-h-14 w-full items-center gap-3.5 px-4 text-left active:bg-ink-850">
          <Icon size={20} aria-hidden className="shrink-0 text-ink-400" />
          <span className="min-w-0 flex-1 py-2"><span className="block text-base leading-6 text-ink-100">{label}</span><span className="block truncate text-sm leading-5 text-ink-400">{hint}</span></span>
          <ChevronRight size={20} aria-hidden className="shrink-0 text-ink-500" />
        </button>
      ))}
    </nav>
  );
}

export function SettingsScreen({ page, line, heardAt, onRetry, onBack, onSaid }: { page: SettingsPage; line: Line; heardAt: number | null; onRetry: () => void; onBack: () => void; onSaid: (result: ActResult) => void }) {
  const view = useVisibleView();
  const { label, page: Page } = PAGES.find((item) => item.id === page)!;
  return (
    <div style={visibleStyle(view)} className="flex h-dvh flex-col bg-ink-950 pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <header className="flex shrink-0 items-center gap-1 border-b border-ink-700 pb-1 pl-1 pr-3 pt-[max(6px,env(safe-area-inset-top))]">
        <button type="button" aria-label="Back" onClick={onBack} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-300 active:bg-ink-800"><ChevronLeft size={24} aria-hidden /></button>
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold text-ink-100">{label}</h1>
        <LineState line={line} heardAt={heardAt} onRetry={onRetry} />
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-[max(24px,env(safe-area-inset-bottom))] pt-4"><Page live={line === 'live'} onSaid={onSaid} /></main>
    </div>
  );
}
