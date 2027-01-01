'use client';

import Link from 'next/link';
import { Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Button, ErrorLine } from '@/components/ui';
import { CATALOGUE } from '@/lib/plugins/catalogue';
import type { CatalogueApp, ConnectedApp } from '@/lib/plugins/types';
import { groupForAdd, linkedApp, needsFirst, searchApps } from '@/lib/plugins/view';
import { AddByAddress } from './AddByAddress';
import { ConnectSheet } from './ConnectSheet';
import { GoogleCard } from './GoogleCard';
import { MicrosoftCard } from './MicrosoftCard';
import { PluginCard } from './PluginCard';
import { PluginDetail } from './PluginDetail';
import { trapTab } from './focusTrap';
import { usePlugins } from './usePlugins';

type Sheet = { kind: 'connect'; app: CatalogueApp } | { kind: 'detail'; id: string } | { kind: 'add' } | null;

const SKELETON = [0, 1, 2, 3, 4, 5];
const GOOGLE_WORDS = /google|gmail|mail|calendar|drive|docs?|sheets?|slides?|files?/i;
/** The search words that bring up the Microsoft 365 card. */
const MICROSOFT_WORDS = /microsoft|outlook|teams|onedrive|sharepoint|office/i;
const GRID = 'grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3';

/** Up and down move one card at a time through a grid of cards, and Tab still moves to the next control. */
function moveCard(event: KeyboardEvent<HTMLElement>) {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  const cards = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-card]'));
  const index = cards.indexOf(document.activeElement as HTMLElement);
  if (index < 0) return;
  event.preventDefault();
  cards[Math.min(cards.length - 1, Math.max(0, index + step))]?.focus();
}

/** The category chips are one Tab stop: the arrow keys move between them, and Enter or Space chooses one. */
function moveChip(event: KeyboardEvent<HTMLElement>) {
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  if (!step) return;
  const chips = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button'));
  const index = chips.indexOf(document.activeElement as HTMLElement);
  if (index < 0) return;
  event.preventDefault();
  chips[Math.min(chips.length - 1, Math.max(0, index + step))]?.focus();
}

/** The Plugins page: find, connect and manage outside apps for both Code and Tic. */
export function PluginsScreen() {
  const { view, loadError, pending, says, load, run } = usePlugins();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [news, setNews] = useState('');
  const [googleOpen, setGoogleOpen] = useState(false);
  const [microsoftOpen, setMicrosoftOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  // The control that opened the sheet, so closing it puts the person back where they were.
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    search.current?.focus();
  }, []);

  // While a sheet is open, Tab stays in it.
  useEffect(() => {
    if (!sheet) return;
    const onKey = (event: globalThis.KeyboardEvent) => trapTab(event);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [sheet]);

  const openSheet = (next: Sheet) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSheet(next);
  };

  const closeSheet = () => {
    const back = opener.current;
    opener.current = null;
    setSheet(null);
    requestAnimationFrame(() => {
      if (back?.isConnected) back.focus();
    });
  };

  const connected = useMemo(() => view?.connected ?? [], [view]);
  const catalogue = view?.catalogue ?? CATALOGUE;
  const filtering = query.trim() !== '' || category !== null;
  // An app that is connected is listed once, above, so it is left out of the add list.
  const connectedIds = useMemo(() => new Set(connected.map((app) => app.id)), [connected]);
  const found = useMemo(() => {
    const byCategory = catalogue.filter((app) => !connectedIds.has(app.id) && (category === null || app.category === category));
    return searchApps(byCategory, query);
  }, [catalogue, category, query, connectedIds]);
  // An app that is not answering, or needs a sign-in again, comes first in Connected.
  const shownConnected = needsFirst(
    searchApps(
      connected.filter((app) => category === null || app.catalogue?.category === category),
      query,
    ),
  );
  const grouped = useMemo(() => groupForAdd(found), [found]);
  // The one Google card is listed when nothing is filtered, or when the search is about Google's apps.
  const showGoogle = category === null && (query.trim() === '' || GOOGLE_WORDS.test(query));
  // The one Microsoft 365 card sits beside Google's, and is listed the same way.
  const showMicrosoft = category === null && (query.trim() === '' || MICROSOFT_WORDS.test(query));
  const categories = useMemo(() => Array.from(new Set(catalogue.map((app) => app.category))), [catalogue]);
  const detailApp = sheet?.kind === 'detail' ? connected.find((app) => app.id === sheet.id) : undefined;

  // A link such as /plugins?app=sentry (from a chat card) opens that app once the list has loaded, then the address is tidied.
  const linkHandled = useRef(false);
  useEffect(() => {
    if (!view || linkHandled.current) return;
    linkHandled.current = true;
    const id = linkedApp(window.location.search);
    if (!id) return;
    window.history.replaceState(window.history.state, '', window.location.pathname);
    if (view.connected.some((app) => app.id === id)) openSheet({ kind: 'detail', id });
    else if (view.catalogue.some((app) => app.id === id)) openSheet({ kind: 'connect', app: view.catalogue.find((app) => app.id === id) as CatalogueApp });
    else setQuery(id);
  }, [view]);

  const onConnected = (line: string | null) => {
    closeSheet();
    setNews(line ?? '');
  };

  if (loadError && !view) {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-3 p-6">
        <h1 className="text-base font-semibold text-ink-100">Plugins</h1>
        <ErrorLine message={loadError === 'offline' ? 'No network. Your apps will show again when you are back online.' : 'Codoptic could not load your apps.'} onRetry={() => void load()} />
      </div>
    );
  }

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-5xl flex-col gap-5 overflow-y-auto p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-base font-semibold text-ink-100">Plugins</h1>
        <p className="text-[13px] leading-5 text-ink-400">Connect an app once. Code and Tic can both use it.</p>
      </header>

      <label className="relative flex min-w-0 items-center">
        <span className="sr-only">Search apps</span>
        <Search size={16} aria-hidden className="pointer-events-none absolute left-3 text-ink-400" />
        <input
          ref={search}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by name or what it does"
          className="ui-row min-h-11 w-full rounded-md border border-ink-600 bg-ink-950 pl-9 pr-3 text-base text-ink-100 placeholder:text-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent sm:min-h-9 sm:text-[13px]"
        />
      </label>

      <div role="group" aria-label="Categories" onKeyDown={moveChip} className="-mx-1 flex shrink-0 flex-nowrap gap-1.5 overflow-x-auto px-1 pb-1 [mask-image:linear-gradient(to_right,black_86%,transparent)] md:flex-wrap md:overflow-visible md:[mask-image:none]">
        {[null, ...categories].map((item) => (
          <button
            key={item ?? 'all'}
            type="button"
            tabIndex={category === item ? 0 : -1}
            aria-pressed={category === item}
            onClick={(event) => {
              setCategory(item);
              event.currentTarget.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
            }}
            className={`ui-target min-h-9 shrink-0 rounded-full border px-3 text-[13px] transition-colors duration-150 ${category === item ? 'border-accent bg-accent/15 font-medium text-accent' : 'border-ink-600 text-ink-300 hover:bg-ink-800'}`}
          >
            {item ?? 'All'}
          </button>
        ))}
      </div>

      <ErrorLine message={says ?? (loadError ? 'Codoptic could not refresh your apps.' : null)} onRetry={loadError ? () => void load() : undefined} />

      <p role="status" aria-live="polite" className="text-[13px] text-accent-cool empty:hidden">
        {news}
      </p>

      {!view ? (
        <div aria-busy="true" aria-label="Loading apps" className={`${GRID} motion-safe:animate-pulse`}>
          {SKELETON.map((item) => (
            <div key={item} className="flex min-h-[72px] items-center gap-3 rounded-xl border border-ink-700 bg-ink-900 p-3">
              <span className="h-10 w-10 rounded-lg bg-ink-700" />
              <span className="flex-1 space-y-2">
                <span className="block h-3 w-1/3 rounded bg-ink-700" />
                <span className="block h-3 w-2/3 rounded bg-ink-800" />
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-6" onKeyDown={moveCard}>
          {showGoogle && (
            <section aria-labelledby="plugins-google" className="flex flex-col gap-2">
              <h2 id="plugins-google" className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">
                Google
              </h2>
              <div className={GRID}>
                <GoogleCard open={googleOpen} onOpen={() => setGoogleOpen(true)} onClose={() => setGoogleOpen(false)} />
              </div>
            </section>
          )}
          {showMicrosoft && (
            <section aria-labelledby="plugins-microsoft" className="flex flex-col gap-2">
              <h2 id="plugins-microsoft" className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">
                Microsoft 365
              </h2>
              <div className={GRID}>
                <MicrosoftCard open={microsoftOpen} onOpen={() => setMicrosoftOpen(true)} onClose={() => setMicrosoftOpen(false)} />
              </div>
            </section>
          )}
          {shownConnected.length > 0 && (
            <section aria-labelledby="plugins-connected" className="flex flex-col gap-2">
              <h2 id="plugins-connected" className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">
                Connected
              </h2>
              <div className={GRID}>
                {shownConnected.map((app: ConnectedApp) => (
                  <PluginCard key={app.id} app={app} onPress={() => openSheet({ kind: 'detail', id: app.id })} />
                ))}
              </div>
            </section>
          )}

          <section aria-labelledby="plugins-add" className="flex flex-col gap-3">
            <h2 id="plugins-add" className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">
              Add an app
            </h2>
            {found.length === 0 ? (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-ink-300">No app matches &ldquo;{query.trim()}&rdquo;.</p>
                <Button onClick={() => openSheet({ kind: 'add' })}>Add by address</Button>
              </div>
            ) : filtering ? (
              <div className={GRID}>
                {found.map((app) => (
                  <PluginCard key={app.id} app={app} pending={pending.has(`connect:${app.id}`)} onPress={() => openSheet({ kind: 'connect', app })} />
                ))}
              </div>
            ) : (
              <>
                {grouped.popular.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <h3 className="text-[13px] font-medium text-ink-400">Popular</h3>
                    <div className={GRID}>
                      {grouped.popular.map((app) => (
                        <PluginCard key={app.id} app={app} pending={pending.has(`connect:${app.id}`)} onPress={() => openSheet({ kind: 'connect', app })} />
                      ))}
                    </div>
                  </div>
                )}
                {grouped.groups.map((group) => (
                  <div key={group.category} className="flex flex-col gap-2">
                    <h3 className="text-[13px] font-medium text-ink-400">{group.category}</h3>
                    <div className={GRID}>
                      {group.apps.map((app) => (
                        <PluginCard key={app.id} app={app} pending={pending.has(`connect:${app.id}`)} onPress={() => openSheet({ kind: 'connect', app })} />
                      ))}
                    </div>
                  </div>
                ))}
              </>
            )}
          </section>
        </div>
      )}

      <section aria-labelledby="plugins-address" className="flex flex-col gap-2 border-t border-ink-700 pt-4">
        <h2 id="plugins-address" className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">
          Add by address or command
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-[13px] text-ink-400">Codoptic has not checked an address or command you add. Only add one you trust.</p>
          <Button onClick={() => openSheet({ kind: 'add' })}>Add by address</Button>
        </div>
      </section>

      <section aria-labelledby="plugins-skills" className="flex flex-col gap-2">
        <h2 id="plugins-skills" className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">
          Skills and bundles
        </h2>
        <p className="text-[13px] text-ink-400">Skills, tool servers and git plugins keep their own screens.</p>
        <div className="flex flex-wrap gap-2">
          <Link href="/code" className="ui-target inline-flex min-h-9 items-center rounded-md border border-ink-600 px-3 text-[13px] text-ink-200 hover:bg-ink-800">
            Code: tool servers and plugins
          </Link>
          <Link href="/tic" className="ui-target inline-flex min-h-9 items-center rounded-md border border-ink-600 px-3 text-[13px] text-ink-200 hover:bg-ink-800">
            Tic: skills
          </Link>
        </div>
      </section>

      {sheet?.kind === 'connect' && <ConnectSheet app={sheet.app} run={run} onClose={closeSheet} onOn={onConnected} />}
      {sheet?.kind === 'detail' && detailApp && <PluginDetail app={detailApp} run={run} onClose={closeSheet} />}
      {sheet?.kind === 'add' && <AddByAddress run={run} onClose={closeSheet} onAdded={(line) => onConnected(line)} />}
    </div>
  );
}
