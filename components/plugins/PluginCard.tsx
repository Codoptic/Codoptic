'use client';

import type { ConnectedApp, CatalogueApp } from '@/lib/plugins/types';
import { monogram, needMark, STATE_TONES, STATE_WORDS, tileTone } from '@/lib/plugins/view';

/** A tile with the app's first letters on a colour from its id. No logos. */
export function MonogramTile({ id, name }: { id: string; name: string }) {
  return (
    <span aria-hidden className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-sm font-semibold ${tileTone(id)}`}>
      {monogram(name)}
    </span>
  );
}

/**
 * One app as one button: the whole card is the target, so Tab stops once and Enter or a press opens it.
 * An app to add says what it does and, if it needs something, a quiet mark. A connected app shows its state as a word beside a dot.
 */
export function PluginCard({ app, pending, onPress }: { app: CatalogueApp | ConnectedApp; pending?: boolean; onPress: () => void }) {
  const connectedApp = 'state' in app ? app : null;
  const catalogue = connectedApp ? connectedApp.catalogue : (app as CatalogueApp);
  const purpose = connectedApp ? (connectedApp.catalogue?.purpose ?? connectedApp.where) : (app as CatalogueApp).purpose;
  const mark = catalogue ? needMark(catalogue) : null;
  const kind = connectedApp ? 'connected' : 'add';
  return (
    <button
      type="button"
      data-card
      data-kind={kind}
      data-id={app.id}
      onClick={onPress}
      aria-busy={pending || undefined}
      className="ui-target group flex min-h-[72px] w-full min-w-0 items-center gap-3 rounded-xl border border-ink-700 bg-ink-900 p-3 text-left transition-colors duration-150 hover:bg-ink-850 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      <MonogramTile id={app.id} name={app.name} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-ink-100" title={app.name}>
          {app.name}
        </span>
        <span className="line-clamp-2 block break-words text-[13px] leading-5 text-ink-400">{purpose}</span>
        {connectedApp ? (
          <span className={`mt-0.5 flex items-center gap-1.5 text-[13px] font-medium ${STATE_TONES[connectedApp.state]}`}>
            <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-current" />
            {STATE_WORDS[connectedApp.state]}
          </span>
        ) : (
          mark && <span className="mt-0.5 block text-[13px] text-ink-400">{mark}</span>
        )}
      </span>
      <span className={`shrink-0 rounded-md px-2.5 py-1 text-[13px] font-medium ${connectedApp ? 'text-ink-300 group-hover:text-ink-100' : 'bg-accent/15 text-accent'}`}>
        {pending ? 'Working' : connectedApp ? 'Manage' : 'Connect'}
      </span>
    </button>
  );
}
