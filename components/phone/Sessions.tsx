'use client';

import { CircleAlert, CircleHelp, FileDiff, Plus, Search, ShieldAlert, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui';
import type { HomeView, NeedView, SessionView } from '@/lib/remote/types';
import { ago, StateWord, useNow } from './parts';
import { seenUntil } from './RunRecap';

const NEED_ICON = { approval: ShieldAlert, question: CircleHelp, review: FileDiff, plan: FileDiff, interrupted: CircleAlert } as const;
/** Fewer than this fit on one screen, so a search field would only take room. */
const SEARCH_FROM = 8;
/** When this phone first showed the list. What ended before that is not news to it. */
const FIRST = 'codoptic:phone-list-from';

function firstShown(): number {
  try {
    const known = Number(localStorage.getItem(FIRST));
    if (known) return known;
    localStorage.setItem(FIRST, String(Date.now()));
  } catch {
    // Without storage nothing is marked new, which is only less helpful.
  }
  return Date.now();
}

/** It ended, or stopped to ask, after this phone last had it open. */
export const isNew = (session: SessionView, since: number): boolean => !session.live && session.updatedAt > Math.max(since, seenUntil(session.runId));

/** m:ss, for a time left. */
const clock = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;

const dayOf = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** Working first, then by the day something last happened. */
export function groups(sessions: readonly SessionView[], now: number): Array<{ name: string; sessions: SessionView[] }> {
  const today = dayOf(now);
  const yesterday = dayOf(today - 1);
  const found = new Map<string, SessionView[]>([['Working', []], ['Today', []], ['Yesterday', []], ['Earlier', []]]);
  for (const session of sessions) {
    const name = session.live ? 'Working' : session.updatedAt >= today ? 'Today' : session.updatedAt >= yesterday ? 'Yesterday' : 'Earlier';
    found.get(name)!.push(session);
  }
  return [...found].filter(([, list]) => list.length).map(([name, list]) => ({ name, sessions: list }));
}

/** Every conversation on the Mac under its own name, with those that wait for an answer on top. */
export function Sessions({ home, onNeed, onOpen, onNew }: { home: HomeView; onNeed: (need: NeedView) => void; onOpen: (session: SessionView) => void; onNew: () => void }) {
  const now = useNow();
  const [since] = useState(firstShown);
  const [find, setFind] = useState('');
  const asked = find.trim().toLowerCase();
  const shown = useMemo(() => {
    const waiting = new Set(home.needs.map((need) => need.runId));
    // A search looks through all of them. Otherwise one that is already on top is not listed twice.
    return home.sessions.filter((session) => (asked ? `${session.title} ${session.project}`.toLowerCase().includes(asked) : !waiting.has(session.runId)));
  }, [home.sessions, home.needs, asked]);

  if (!home.sessions.length && !home.needs.length) {
    return (
      <div className="space-y-4 pt-2">
        <p className="text-base leading-6 text-ink-300">No sessions yet. Start one here, or in Codoptic on your Mac.</p>
        <Button icon={Plus} tone="go" filled className="min-h-12 w-full !text-base" onClick={onNew}>Start a session</Button>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {home.sessions.length >= SEARCH_FROM && (
        <div className="relative">
          <Search size={18} aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-400" />
          <input type="search" value={find} onChange={(event) => setFind(event.target.value)} aria-label="Search sessions" placeholder="Search" className="h-11 w-full rounded-xl border border-ink-700 bg-ink-900 pl-10 pr-11 text-base text-ink-100 placeholder:text-ink-400 [&::-webkit-search-cancel-button]:hidden" />
          {find && <button type="button" aria-label="Clear the search" onClick={() => setFind('')} className="absolute right-0 top-0 inline-flex h-11 w-11 items-center justify-center text-ink-400"><X size={18} aria-hidden /></button>}
        </div>
      )}
      {!asked && home.needs.length > 0 && (
        <section aria-labelledby="needs">
          <h2 id="needs" className="mb-2 text-sm font-semibold text-warn">Needs you</h2>
          <ul className="space-y-3">{home.needs.map((need) => <li key={need.id}><Need need={need} now={now} onPress={() => onNeed(need)} /></li>)}</ul>
        </section>
      )}
      {groups(shown, now).map((group) => (
        <section key={group.name} aria-label={group.name}>
          <h2 className="mb-0.5 text-sm font-semibold text-ink-400">{group.name}</h2>
          <ul>{group.sessions.map((session) => <li key={session.sessionId}><Row session={session} fresh={isNew(session, since)} now={now} onPress={() => onOpen(session)} /></li>)}</ul>
        </section>
      ))}
      {asked && !shown.length && <p className="text-base text-ink-300">No session matches “{find.trim()}”.</p>}
    </div>
  );
}

function Need({ need, now, onPress }: { need: NeedView; now: number; onPress: () => void }) {
  const Icon = NEED_ICON[need.kind];
  return (
    <button type="button" onClick={onPress} className={`flex w-full gap-3 rounded-2xl border bg-ink-900 p-4 text-left active:bg-ink-800 ${need.critical ? 'border-danger/60' : 'border-ink-600'}`}>
      <Icon size={22} aria-hidden className={`mt-0.5 shrink-0 ${need.critical ? 'text-danger' : 'text-warn'}`} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2"><span className="truncate text-base font-semibold leading-6 text-ink-100">{need.task}</span><span className="shrink-0 text-[13px] text-ink-400">{ago(need.since, now)}</span></span>
        <span className="block text-[15px] leading-[22px] text-ink-200">{need.critical && <span className="font-medium text-danger">Critical. </span>}{need.message.headline}</span>
        {(need.message.detail ?? need.message.body) && <span className={`mt-1 line-clamp-3 break-words text-ink-300 ${need.message.detail ? 'font-mono text-[13px] leading-5' : 'text-[15px] leading-[22px]'}`}>{need.message.detail ?? need.message.body}</span>}
        <span className="mt-1 block truncate text-[13px] text-ink-400">{need.project}</span>
        {need.expiresAt && need.expiresAt > now && <span className="mt-1 block text-[13px] text-warn">Declined by itself in {clock(need.expiresAt - now)} if nobody answers</span>}
      </span>
    </button>
  );
}

function Row({ session, fresh, now, onPress }: { session: SessionView; fresh: boolean; now: number; onPress: () => void }) {
  // One that ended well needs no word: the list is quiet, and what is not finished stands out.
  const quiet = session.state === 'done' && !session.needsLook;
  return (
    <button type="button" onClick={onPress} className="-mx-3 flex min-h-[60px] w-[calc(100%+24px)] items-center gap-3 rounded-xl px-3 py-2 text-left active:bg-ink-850">
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className={`truncate text-base leading-6 text-ink-100 ${fresh ? 'font-semibold' : ''}`}>{session.title}</span>
          <span className="shrink-0 text-[13px] tabular-nums text-ink-400">{ago(session.updatedAt, now)}</span>
        </span>
        <span className="flex items-center gap-2 text-[13px] leading-5 text-ink-400"><span className="truncate">{session.project}</span>{!quiet && <span className="shrink-0"><StateWord state={session.state} needsLook={session.needsLook} /></span>}</span>
      </span>
      {fresh && <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent"><span className="sr-only">New</span></span>}
    </button>
  );
}
