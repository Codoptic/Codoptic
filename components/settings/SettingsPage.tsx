'use client';

import { useEffect, useState } from 'react';
import { AppWindow, Bell, Bot, ChevronDown, Coffee, Gauge, HeartPulse, Image as ImageIcon, Info, KeyRound, Laptop, Mic, type LucideIcon, Search, Smartphone } from 'lucide-react';
import { AlertSettingsPage } from '@/components/alerts/AlertSettingsPage';
import { HealthPanel } from '@/components/health/HealthPanel';
import { AgentsSettings } from './AgentsSettings';
import { KeepAwakeSettings } from './KeepAwakeSettings';
import { AlwaysOnSettings } from './AlwaysOnSettings';
import { BrowsersSettings } from './BrowsersSettings';
import { BudgetSettings } from './BudgetSettings';
import { MacControlSettings } from './MacControlSettings';
import { AskKeySettings } from './AskKeySettings';
import { ModelsSettings } from './ModelsSettings';
import { PhoneSettings } from './PhoneSettings';
import { SpeechSettings } from './SpeechSettings';
import { PicturesSettings } from './PicturesSettings';
import { SearchSettings } from './SearchSettings';

export const SETTINGS_SECTIONS = ['models', 'speech', 'pictures', 'search', 'browsers', 'mac', 'awake', 'agents', 'phone', 'alerts', 'budgets', 'health', 'about'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

const LABELS: Record<SettingsSection, { label: string; hint: string; icon: LucideIcon }> = {
  models: { label: 'Models and keys', hint: '', icon: KeyRound },
  speech: { label: 'Speech', hint: '', icon: Mic },
  pictures: { label: 'Pictures', hint: '', icon: ImageIcon },
  search: { label: 'Search', hint: '', icon: Search },
  browsers: { label: 'Browsers', hint: '', icon: AppWindow },
  mac: { label: 'Mac apps', hint: '', icon: Laptop },
  awake: { label: 'Keep awake', hint: '', icon: Coffee },
  agents: { label: 'Agents', hint: '', icon: Bot },
  phone: { label: 'Phone', hint: '', icon: Smartphone },
  alerts: { label: 'Alerts', hint: '', icon: Bell },
  budgets: { label: 'Budgets', hint: '', icon: Gauge },
  health: { label: 'Health', hint: '', icon: HeartPulse },
  about: { label: 'About', hint: '', icon: Info },
};

/** The section named in a URL hash such as #models. Anything else opens Models. */
export function sectionFromHash(hash: string): SettingsSection {
  const name = hash.replace(/^#/, '');
  return (SETTINGS_SECTIONS as readonly string[]).includes(name) ? (name as SettingsSection) : 'models';
}

export function SettingsPage() {
  const [section, setSection] = useState<SettingsSection>('models');
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const sync = () => setSection(sectionFromHash(window.location.hash));
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  const current = LABELS[section];

  const nav = (
    <ul className="space-y-1" aria-label="Settings sections">
      {SETTINGS_SECTIONS.map((id) => {
        const item = LABELS[id];
        const on = id === section;
        return (
          <li key={id}>
            <a
              href={`#${id}`}
              aria-current={on ? 'page' : undefined}
              onClick={() => setMenuOpen(false)}
              className={`ui-target flex min-h-11 items-center gap-3 rounded-md px-3 text-sm transition-colors ${
                on ? 'bg-ink-800 text-ink-100' : 'text-ink-300 hover:bg-ink-850 hover:text-ink-100'
              }`}
            >
              <item.icon size={16} strokeWidth={1.9} aria-hidden className={on ? 'text-accent' : ''} />
              {item.label}
            </a>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-ink-850 text-ink-100">
      <header className="shrink-0 border-b border-accent/15 px-4 py-3 sm:px-6">
        <h1 className="text-lg font-medium">Settings</h1>
      </header>

      {/* Phone and tablet: one menu for the sections. Wide screens use the side list instead. */}
      <div className="shrink-0 border-b border-accent/15 px-4 py-2 lg:hidden">
        <button
          type="button"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? 'settings-section-menu' : undefined}
          onClick={() => setMenuOpen((v) => !v)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && menuOpen) setMenuOpen(false);
          }}
          className="ui-target flex min-h-11 w-full items-center justify-between gap-2 rounded-md border border-ink-700 bg-ink-900 px-3 text-sm"
        >
          <span className="flex items-center gap-2">
            <current.icon size={16} aria-hidden className="text-accent" />
            {current.label}
          </span>
          <ChevronDown size={16} aria-hidden className={`transition-transform ${menuOpen ? 'rotate-180' : ''}`} />
        </button>
        {menuOpen && (
          <div id="settings-section-menu" className="mt-2 rounded-md border border-ink-700 bg-ink-900 p-1">
            {nav}
          </div>
        )}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[220px_minmax(0,1fr)]">
        <nav className="hidden border-r border-ink-700 lg:block" aria-label="Settings">
          {/* The column is as tall as the page; the list in it stays in view. */}
          <div className="sticky top-0 max-h-[calc(100dvh-4rem)] overflow-y-auto p-3">{nav}</div>
        </nav>

        <main className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
          <section id={section} aria-labelledby={`${section}-heading`} className="space-y-4">
            <div>
              <h2 id={`${section}-heading`} className="text-base font-medium text-ink-100">{current.label}</h2>
            </div>
            {section === 'models' && <ModelsSettings />}
            {section === 'speech' && <SpeechSettings />}
            {section === 'pictures' && <PicturesSettings />}
            {section === 'search' && <SearchSettings />}
            {section === 'browsers' && <BrowsersSettings />}
            {section === 'mac' && <MacControlSettings />}
            {section === 'mac' && <AskKeySettings />}
            {section === 'awake' && <KeepAwakeSettings />}
            {section === 'awake' && <AlwaysOnSettings />}
            {section === 'agents' && <AgentsSettings />}
            {section === 'phone' && <PhoneSettings />}
            {section === 'alerts' && <AlertsSection />}
            {section === 'budgets' && <BudgetSettings />}
            {section === 'health' && <HealthPanel />}
            {section === 'about' && <AboutSection />}
          </section>
        </main>
      </div>
    </div>
  );
}

function AlertsSection() {
  // AlertSettingsPage owns its own content; this only places it in the section.
  return <AlertSettingsPage />;
}

function AboutSection() {
  return (
    <div className="space-y-3 text-sm text-ink-300">
      <p>Runs on this computer. Repository files stay here.</p>
      <p>Code goes only to the model provider you chose. Alerts and the phone link send run text through the services you set up.</p>
      <section aria-labelledby="about-authorship" className="space-y-1 border-t border-ink-700 pt-4">
        <h3 id="about-authorship" className="text-sm font-semibold text-ink-100">Acknowledgement of authorship</h3>
        <p>Codoptic is designed and built by Liam Le (Lelekhoa1812).</p>
        <p>© 2026. Released under the MIT licence. The open-source packages it uses keep their own licences.</p>
      </section>
    </div>
  );
}
