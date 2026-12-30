'use client';

import { ErrorLine } from '@/components/ui';
import { STATE_TONES, STATE_WORDS } from '@/lib/plugins/view';
import { usePlugins } from './usePlugins';

/** On the phone: the apps that are connected and their state. Apps are added and changed on the Mac. */
export function PhonePluginsPage() {
  const { view, loadError, load } = usePlugins();
  if (!view) {
    return (
      <div className="flex flex-col gap-3 p-4">
        {loadError ? <ErrorLine message={loadError === 'offline' ? 'No network. Try again when you are back online.' : 'Codoptic could not load your apps.'} onRetry={() => void load()} /> : <p aria-busy="true" className="text-ink-400">Loading apps</p>}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4 p-4">
      <p className="text-[13px] leading-5 text-ink-400">Apps are added on the Mac. Here you can see what is connected.</p>
      {view.connected.length === 0 ? (
        <p className="text-ink-300">Nothing is connected yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-ink-800 rounded-xl border border-ink-700">
          {view.connected.map((app) => (
            <li key={app.id} className="flex min-h-11 items-center justify-between gap-3 px-3 py-2">
              <span className="min-w-0 truncate text-ink-100">{app.name}</span>
              <span className={`flex shrink-0 items-center gap-1.5 text-[13px] font-medium ${STATE_TONES[app.state]}`}>
                <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-current" />
                {STATE_WORDS[app.state]}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
