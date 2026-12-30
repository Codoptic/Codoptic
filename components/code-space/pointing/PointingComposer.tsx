'use client';

import { Crosshair, Pencil, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { IconButton } from '@/components/ui';
import { PICTURE_MAX_COUNT } from '@/lib/code-space/images/pictures';
import { NO_ADDRESS_MESSAGE, POINT_NOTE_MAX, POINT_NOTICES, pointedImages, withPointed, type Pointed } from '@/lib/code-space/pointing/format';
import { addChip, loadPointed, removeChip, savePointed, splitForSteer, updateNote } from '@/lib/code-space/pointing/chips';

/** The line when no tab is shared, as the server words it (kept here for the offer). */
const NO_TAB_NOTICE = 'Share the preview tab first. In your browser, open the tab, click the Codoptic button and choose Let Codoptic use this tab.';

/** How often the composer asks Codoptic for the picks made since it last asked. */
const TAKE_EVERY_MS = 600;
/** How long the notice about a frame from another site stays, when the person does not point again first. */
export const FRAME_NOTICE_MS = 4000;

/** Set while this page points, so a reload knows there is a picker to end, and an ordinary page asks the server nothing. */
const POINTING_KEY = 'codoptic.pointing';
const markPointing = (on: boolean) => {
  try {
    if (on) sessionStorage.setItem(POINTING_KEY, '1');
    else sessionStorage.removeItem(POINTING_KEY);
  } catch { /* Without the store, the picker still ends with Escape. */ }
};
const wasPointing = () => {
  try { return sessionStorage.getItem(POINTING_KEY) === '1'; } catch { return false; }
};

/** The shared tabs, or why there are none (the server's answer to "tabs"). */
type TabsReply = { status: string; tabs?: Array<{ tabId: number; local: boolean; host: string }>; message?: string };

async function post<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch('/api/code-space/point', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await res.json()) as T;
}

/**
 * The points for the message box of one conversation: starts and stops the picker on the shared preview tab, collects each
 * pick as it comes, and keeps the chips with the draft. What is sent is built by withPointed and pointedImages.
 */
export function usePointingDraft(sessionId: string | undefined, projectRoot?: string) {
  const key = sessionId ?? '';
  const [owner, setOwner] = useState(key);
  const [items, setItems] = useState<Pointed[]>(() => loadPointed(key));
  const [pointing, setPointing] = useState(false);
  const [notice, setNoticeState] = useState<string | null>(null);
  /** A notice that goes by itself: the frame one, which is gone once the person carries on. */
  const fleeting = useRef(false);
  const [noticeTick, setNoticeTick] = useState(0);
  const showNotice = (text: string | null, goesAway = false) => {
    fleeting.current = goesAway && text !== null;
    setNoticeState(text);
    setNoticeTick((tick) => tick + 1);
  };
  /** The app's address, when the server knows it and no tab is shared yet: the line offers to open it. */
  const [origin, setOrigin] = useState<string | null>(null);
  const cursor = useRef(0);
  // A different conversation brings its own chips back, rather than the last one's.
  if (owner !== key) {
    setOwner(key);
    setItems(loadPointed(key));
    setNoticeState(null);
    setOrigin(null);
  }
  useEffect(() => savePointed(key, items), [key, items]);

  useEffect(() => {
    if (!fleeting.current) return;
    const timer = setTimeout(() => {
      fleeting.current = false;
      setNoticeState(null);
    }, FRAME_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [noticeTick]);

  // A reload of this page leaves the picker running with nobody to take its picks: it is ended here. Leaving the composer ends it too.
  const pointingNow = useRef(false);
  useEffect(() => {
    if (wasPointing()) void post({ do: 'stop' }).catch(() => undefined);
    markPointing(false);
    return () => {
      if (!pointingNow.current) return;
      markPointing(false);
      void post({ do: 'stop' }).catch(() => undefined);
    };
  }, []);
  useEffect(() => {
    if (pointing !== pointingNow.current) markPointing(pointing);
    pointingNow.current = pointing;
  }, [pointing]);

  useEffect(() => {
    if (!pointing) return;
    const timer = setInterval(() => {
      void post<{ picks?: Pointed[]; next?: number; ended?: string | null; notice?: string | null; error?: string }>({ do: 'take', cursor: cursor.current }).then((taken) => {
        if (taken.error) return;
        cursor.current = taken.next ?? cursor.current;
        if (taken.notice) showNotice(POINT_NOTICES[taken.notice] ?? null, taken.notice === 'otherSite');
        // The person has carried on pointing, so the frame notice is no longer news.
        if ((taken.picks ?? []).length && fleeting.current) showNotice(null);
        for (const pick of taken.picks ?? []) setItems((now) => {
          const added = addChip(now, pick);
          if (added.full) showNotice('Eight points is the most. Send these first.');
          return added.items;
        });
        if (taken.ended) {
          setPointing(false);
          showNotice(POINT_NOTICES[taken.ended] ?? null);
        }
      }).catch(() => undefined);
    }, TAKE_EVERY_MS);
    return () => clearInterval(timer);
  }, [pointing]);

  const start = async () => {
    const tabs = await post<TabsReply>({ do: 'tabs' }).catch((): TabsReply => ({ status: 'failed', message: 'Codoptic could not reach the browser. Try again.' }));
    if (tabs.status !== 'ok' || !tabs.tabs) {
      if (tabs.status !== 'noTab') return showNotice(tabs.message ?? 'Share the preview tab first.');
      // No tab is shared: say what to do, and offer to open the app when the server has said where it is.
      const known = projectRoot
        ? await post<{ origin?: string | null }>({ do: 'preview', projectRoot }).catch(() => ({ origin: null }))
        : { origin: null };
      setOrigin(known.origin ?? null);
      return showNotice(known.origin ? (tabs.message ?? NO_TAB_NOTICE) : NO_ADDRESS_MESSAGE);
    }
    setOrigin(null);
    const tab = tabs.tabs.find((t) => t.local) ?? tabs.tabs[0]!;
    const started = await post<{ ok?: boolean; error?: string }>({ do: 'start', tabId: tab.tabId });
    if (started.error) return showNotice(started.error);
    cursor.current = 0;
    showNotice(`Pointing at ${tab.host}. Click an element. Press Escape to finish.`);
    setPointing(true);
  };
  /** Opens the app's address in a tab Codoptic may use. The person still presses Point to start on it. */
  const openPreview = async () => {
    type Opened = { ok?: boolean; host?: string; error?: string };
    const opened = await post<Opened>({ do: 'open', projectRoot: projectRoot ?? '' }).catch((): Opened => ({ error: 'Codoptic could not reach the browser. Try again.' }));
    if (opened.error || !opened.ok) return showNotice(opened.error ?? 'The browser did not open the preview.');
    setOrigin(null);
    showNotice(`Opened ${opened.host} in a Codoptic tab. Press Point at the preview to start.`);
  };
  const stop = async () => {
    setPointing(false);
    showNotice(null);
    setOrigin(null);
    await post({ do: 'stop' }).catch(() => undefined);
  };

  return {
    items,
    notice,
    /** The one-click line under the message box: open the app when its address is known. */
    offer: origin ? { label: 'Open the preview', onClick: () => void openPreview() } : null,
    pointing,
    start,
    stop,
    remove: (id: string) => setItems((now) => removeChip(now, id)),
    updateNote: (id: string, note: string) => setItems((now) => updateNote(now, id, note)),
    clear: () => setItems([]),
    /** The pictures of the points that still fit beside `attached` pictures the person chose. */
    images: (attached = 0) => pointedImages(items, PICTURE_MAX_COUNT - attached),
    /** The message with the points after it, as it is sent. */
    text: (message: string) => withPointed(message, items),
    /** Send now: the message with the points that can go as words, and those that wait for the next message with a picture. */
    steerText: (message: string) => withPointed(message, splitForSteer(items).now),
    clearSteered: () => setItems((now) => splitForSteer(now).later),
    /** Whether some points wait for the next message because they have a picture a steer cannot carry. */
    waitingPictures: items.some((p) => p.picture),
  };
}

/** The button by the composer. Pressed again, it finishes pointing. */
export function PointingButton({ pointing, disabled, onStart, onStop }: { pointing: boolean; disabled: boolean; onStart: () => void; onStop: () => void }) {
  return (
    <IconButton
      icon={Crosshair}
      label="Point at the preview"
      tip={pointing ? 'Finish pointing' : 'Point at the preview'}
      pressed={pointing}
      disabled={disabled}
      onClick={pointing ? onStop : onStart}
    />
  );
}

function ChipView({ item, onRemove, onNote }: { item: Pointed; onRemove: (id: string) => void; onNote: (id: string, note: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.note);
  const label = `${item.tag}${item.name ? ` “${item.name}”` : ''}`;
  const named = item.name || item.tag;
  return (
    <li className="relative flex max-w-[260px] min-w-0 gap-2 rounded-lg border border-ink-700 bg-ink-850 p-1.5">
      {item.picture ? (
        // A data address from the browser: next/image cannot load it, so a plain image is used.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`data:${item.picture.mediaType};base64,${item.picture.data}`} alt={`Picture of ${label}`} className="h-14 w-16 shrink-0 rounded object-cover object-top" />
      ) : (
        <span className="flex h-14 w-16 shrink-0 items-center justify-center rounded bg-ink-900 text-[11px] text-ink-400">No picture</span>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12px] font-medium text-ink-200">{label}</p>
        {editing ? (
          <form onSubmit={(event) => { event.preventDefault(); onNote(item.id, draft.trim().slice(0, POINT_NOTE_MAX)); setEditing(false); }} className="mt-0.5 flex gap-1">
            <input aria-label={`Note for ${label}`} value={draft} maxLength={POINT_NOTE_MAX} onChange={(event) => setDraft(event.target.value)} className="min-w-0 flex-1 rounded border border-ink-600 bg-ink-900 px-1.5 text-[12px] text-ink-100" />
            <button type="submit" className="rounded px-1.5 text-[12px] text-ink-100 hover:bg-ink-800">Save</button>
          </form>
        ) : (
          <p className="truncate text-[12px] text-ink-300">{item.note || 'No note'}</p>
        )}
        <details className="mt-0.5 text-[11px] text-ink-400">
          <summary className="cursor-pointer select-none">Details</summary>
          <p className="break-all">{item.url}</p>
          <p className="break-all">{item.selector} ({item.selectorKind})</p>
          <p>{Math.round(item.box.width)}×{Math.round(item.box.height)}</p>
          {item.source ? <p>{[item.source.component, item.source.file && `${item.source.file}${item.source.line ? `:${item.source.line}` : ''}`].filter(Boolean).join(' in ')} ({item.source.likely ? 'likely' : 'exact'})</p> : null}
        </details>
      </div>
      <div className="flex shrink-0 flex-col gap-0.5">
        <button type="button" onClick={() => { setDraft(item.note); setEditing((v) => !v); }} aria-label={`Edit note: ${named}`} className="flex h-6 w-6 items-center justify-center rounded text-ink-400 hover:text-ink-100"><Pencil size={13} aria-hidden /></button>
        <button type="button" onClick={() => onRemove(item.id)} aria-label={`Remove point: ${named}`} className="flex h-6 w-6 items-center justify-center rounded text-ink-400 hover:text-danger"><X size={13} aria-hidden /></button>
      </div>
    </li>
  );
}

/** The points waiting for the next message, each with its note, and one line about pointing when there is something to say. */
export function PointingTray({ items, notice, offer, onRemove, onNote }: { items: Pointed[]; notice: string | null; offer?: { label: string; onClick: () => void } | null; onRemove: (id: string) => void; onNote: (id: string, note: string) => void }) {
  if (!items.length && !notice && !offer) return null;
  return (
    <div data-pointing-tray className="mb-2 flex min-w-0 flex-col gap-2">
      {items.length ? (
        <ul aria-label="Points for this message" className="flex flex-wrap gap-2">
          {items.map((item) => <ChipView key={item.id} item={item} onRemove={onRemove} onNote={onNote} />)}
        </ul>
      ) : null}
      {notice || offer ? (
        <p role="status" aria-live="polite" aria-atomic="true" className="flex flex-wrap items-center gap-x-3 text-[13px] leading-[18px] text-ink-400">
          {notice}
          {offer ? <button type="button" onClick={offer.onClick} title="Open the app's address in a tab Codoptic may use" className="rounded-md border border-ink-600 px-2 py-0.5 text-ink-100 hover:bg-ink-800">{offer.label}</button> : null}
        </p>
      ) : null}
    </div>
  );
}
