'use client';

import { useEffect, useState } from 'react';
import { AppWindow, Bell, ChevronDown, HeartPulse, Info, KeyRound, type LucideIcon, Laptop, Smartphone } from 'lucide-react';
import { AlertSettingsPage } from '@/components/alerts/AlertSettingsPage';
import { HealthPanel } from '@/components/health/HealthPanel';
import { BrowsersSettings } from './BrowsersSettings';
import { MacControlSettings } from './MacControlSettings';
import { ModelsSettings } from './ModelsSettings';
import { PhoneSettings } from './PhoneSettings';

export const SETTINGS_SECTIONS = ['models', 'browsers', 'mac', 'phone', 'alerts', 'health', 'about'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

const LABELS: Record<SettingsSection, { label: string; hint: string; icon: LucideIcon }> = {
  models: { label: 'Models and keys', hint: 'Which provider and model answer, and where keys live', icon: KeyRound },
  browsers: { label: 'Browsers', hint: 'Let the agent work in your own browser, where you are signed in', icon: AppWindow },
  mac: { label: 'Mac apps', hint: 'Let the agent look at and use other apps on this Mac', icon: Laptop },
  phone: { label: 'Phone', hint: 'Follow and steer runs from your phone, wherever you are', icon: Smartphone },
  alerts: { label: 'Alerts', hint: 'Mac, email and ntfy alerts for finished and failed runs', icon: Bell },
  health: { label: 'Health', hint: 'Checks that the local server and its tools are working', icon: HeartPulse },
  about: { label: 'About', hint: 'How Codoptic handles your code', icon: Info },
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
          aria-controls="settings-section-menu"
          onClick={() => setMenuOpen((v) => !v)}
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
        <nav className="hidden border-r border-accent/15 p-3 lg:sticky lg:top-0 lg:block lg:self-start" aria-label="Settings">
          {nav}
        </nav>

        <main className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
          <section id={section} aria-labelledby={`${section}-heading`} className="space-y-4">
            <div>
              <h2 id={`${section}-heading`} className="text-base font-medium text-ink-100">{current.label}</h2>
              <p className="text-sm text-ink-400">{current.hint}</p>
            </div>
            {section === 'models' && <ModelsSettings />}
            {section === 'browsers' && <BrowsersSettings />}
            {section === 'mac' && <MacControlSettings />}
            {section === 'phone' && <PhoneSettings />}
            {section === 'alerts' && <AlertsSection />}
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
      <p>Codoptic runs on this computer. Your repository is read here, and the diagrams and code it produces are saved here.</p>
      <p>When you generate a diagram, the repository content needed for it is sent to the provider you chose. Nothing else leaves this computer for a model.</p>
    </div>
  );
}
