'use client';

import { Archive, ChevronDown, ChevronLeft, FileText, CircleAlert, CircleHelp, FileDiff, Plus, Search, ShieldAlert, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { AgentMark } from '@/components/agents/AgentMark';
import { Button, IconButton } from '@/components/ui';
import { agentName } from '@/lib/agents/outside/types';
import type { HomeView, NeedView, SessionView } from '@/lib/remote/types';

/** One page of sessions, from the server, for a search or for the sessions after the first page. */
interface Page { query: string; sessions: SessionView[]; cursor: string | null }

/** The conversations put away under Archived, a page at a time. Loaded when the view is opened. */
function useArchived(on: boolean) {
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!on) return undefined;
    let stale = false;
    fetch('/api/phone/home?archived=1').then((response) => response.json()).then((next: { sessions: SessionView[]; nextCursor: string | null }) => { if (!stale) setPage({ query: '', sessions: next.sessions, cursor: next.nextCursor }); }).catch(() => undefined);
    return () => { stale = true; };
  }, [on]);
  const more = () => {
    if (!page?.cursor || busy) return;
    setBusy(true);
    fetch(`/api/phone/home?archived=1&cursor=${encodeURIComponent(page.cursor)}`).then((response) => response.json()).then((next: { sessions: SessionView[]; nextCursor: string | null }) => setPage((now) => now && { ...now, sessions: [...now.sessions, ...next.sessions], cursor: next.nextCursor })).catch(() => undefined).finally(() => setBusy(false));
  };
  return { page, busy, more };
}

/** Search runs on the Mac over every conversation. The list after the first page loads when asked for. */
function usePages(asked: string, home: HomeView) {
  const [search, setSearch] = useState<Page | null>(null);
  const [older, setOlder] = useState<Page>({ query: '', sessions: [], cursor: null });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!asked) return undefined;
    const timer = setTimeout(() => {
      fetch(`/api/phone/home?q=${encodeURIComponent(asked)}`).then((response) => response.json()).then((page: { sessions: SessionView[]; nextCursor: string | null }) => setSearch({ query: asked, sessions: page.sessions, cursor: page.nextCursor })).catch(() => undefined);
    }, 250);
    return () => clearTimeout(timer);
  }, [asked]);
  const cursor = asked ? search?.cursor : older.cursor ?? home.sessionsCursor ?? null;
  const more = () => {
    if (!cursor || busy) return;
    setBusy(true);
    fetch(`/api/phone/home?${asked ? `q=${encodeURIComponent(asked)}&` : ''}cursor=${encodeURIComponent(cursor)}`).then((response) => response.json()).then((page: { sessions: SessionView[]; nextCursor: string | null }) => {
      if (asked) setSearch((now) => now && { ...now, sessions: [...now.sessions, ...page.sessions], cursor: page.nextCursor });
      else setOlder((now) => ({ query: '', sessions: [...now.sessions, ...page.sessions], cursor: page.nextCursor }));
    }).catch(() => undefined).finally(() => setBusy(false));
  };
  const found = asked && search?.query === asked ? search.sessions : null;
  return { found, older: older.sessions, cursor, more, busy };
}
import { ago, StateWord, useNow } from './parts';
import { seenUntil } from './RunRecap';
import { ReportsSheet } from './Reports';

const NEED_ICON = { approval: ShieldAlert, question: CircleHelp, review: FileDiff, plan: FileDiff, interrupted: CircleAlert } as const;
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
  const found = new Map<string, SessionView[]>([['Pinned', []], ['Working', []], ['Today', []], ['Yesterday', []], ['Earlier', []]]);
  for (const session of sessions) {
    const name = session.pinned ? 'Pinned' : session.live ? 'Working' : session.updatedAt >= today ? 'Today' : session.updatedAt >= yesterday ? 'Yesterday' : 'Earlier';
    found.get(name)!.push(session);
  }
  return [...found].filter(([, list]) => list.length).map(([name, list]) => ({ name, sessions: list }));
}

/** Every conversation on the Mac under its own name, with those that wait for an answer on top. */
/** `heldBy` counts the messages each session has waiting for the line. */
export function Sessions({ home, heldBy = {}, pause, onNeed, onOpen, onNew }: { home: HomeView; /** The switch that holds every run, while something runs. */ pause?: React.ReactNode; heldBy?: Record<string, number>; onNeed: (need: NeedView) => void; onOpen: (session: SessionView) => void; onNew: () => void }) {
  const now = useNow();
  const [since] = useState(firstShown);
  const [find, setFind] = useState('');
  const asked = find.trim().toLowerCase();
  const pages = usePages(asked, home);
  const [archivedView, setArchivedView] = useState(false);
  const put = useArchived(archivedView);
  const [reports, setReports] = useState(false);
  const shown = useMemo(() => {
    const seen = new Set<string>();
    const unique = (list: readonly SessionView[]) => list.filter((session) => !seen.has(session.sessionId) && seen.add(session.sessionId));
    const loaded = [...home.sessions, ...pages.older];
    // A search shows what is loaded at once, then every match the Mac finds across all sessions.
    if (asked) return unique([...loaded.filter((session) => `${session.title} ${session.project}`.toLowerCase().includes(asked)), ...(pages.found ?? [])]);
    const waiting = new Set(home.needs.map((need) => need.runId));
    // One that is already on top under Needs you is not listed twice.
    return unique(loaded).filter((session) => !waiting.has(session.runId));
  }, [home.sessions, home.needs, asked, pages.found, pages.older]);

  if (!home.sessions.length && !home.needs.length) {
    return (
      <div className="space-y-4 pt-2">
        <p className="text-base leading-6 text-ink-300">No sessions yet. Start one here, or in Codoptic on your Mac.</p>
        <Button icon={Plus} tone="go" filled className="min-h-12 w-full !text-base" onClick={onNew}>Start a session</Button>
      </div>
    );
  }
  if (archivedView) return (
    <div className="space-y-6">
      <section aria-label="Archived">
        <div className="mb-1 flex items-center gap-1">
          <button type="button" aria-label="Back to all sessions" title="Back to all sessions" onClick={() => setArchivedView(false)} className={`${TOOL} -ml-3`}><ChevronLeft size={22} aria-hidden /></button>
          <h2 className="text-base font-semibold text-ink-100">Archived</h2>
        </div>
        {put.page && !put.page.sessions.length && <p className="text-base text-ink-300">Nothing is archived. Archive a session from its menu to put it away here.</p>}
        <ul>{put.page?.sessions.map((session) => <li key={session.sessionId}><Row session={session} fresh={false} held={heldBy[session.sessionId] ?? 0} now={now} onPress={() => onOpen(session)} /></li>)}</ul>
      </section>
      {put.page?.cursor && <div className="flex justify-center"><IconButton icon={ChevronDown} label="Show older sessions" tip="Show older sessions" className="!h-11 !w-11" busy={put.busy} disabled={put.busy} onClick={put.more} /></div>}
    </div>
  );
  return (
    <div className="space-y-5">
      {reports && <ReportsSheet onClose={() => setReports(false)} />}
      <Bar pause={pause} onReports={() => setReports(true)} onArchived={() => setArchivedView(true)}>
        <div className="relative">
          <Search size={18} aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-400" />
          <input type="search" value={find} onChange={(event) => setFind(event.target.value)} aria-label="Search sessions" placeholder="Search" className="h-11 w-full rounded-xl border border-ink-700 bg-ink-900 pl-10 pr-11 text-base text-ink-100 placeholder:text-ink-400 [&::-webkit-search-cancel-button]:hidden" />
          {find && <button type="button" aria-label="Clear the search" onClick={() => setFind('')} className="absolute right-0 top-0 inline-flex h-11 w-11 items-center justify-center text-ink-400"><X size={18} aria-hidden /></button>}
        </div>
      </Bar>
      {!asked && home.needs.length > 0 && (
        <section aria-labelledby="needs">
          <h2 id="needs" className="mb-2 text-sm font-semibold text-warn">Needs you</h2>
          <ul className="space-y-3">{home.needs.map((need) => <li key={need.id}><Need need={need} now={now} onPress={() => onNeed(need)} /></li>)}</ul>
        </section>
      )}
      {groups(shown, now).map((group) => (
        <section key={group.name} aria-label={group.name}>
          <h2 className="mb-0.5 text-sm font-semibold text-ink-400">{group.name}</h2>
          <ul>{group.sessions.map((session) => <li key={session.sessionId}><Row session={session} fresh={isNew(session, since)} held={heldBy[session.sessionId] ?? 0} now={now} onPress={() => onOpen(session)} /></li>)}</ul>
        </section>
      ))}
      {pages.cursor && <div className="flex justify-center"><IconButton icon={ChevronDown} label="Show older sessions" tip="Show older sessions" className="!h-11 !w-11" busy={pages.busy} disabled={pages.busy} onClick={pages.more} /></div>}
      {asked && pages.found && !shown.length && <p className="text-base text-ink-300">No session matches “{find.trim()}”.</p>}
    </div>
  );
}

const TOOL = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink-300 active:bg-ink-800';

/** One row over the list: the search, then what can be done with all of it. */
function Bar({ children, pause, onReports, onArchived }: { children?: React.ReactNode; pause?: React.ReactNode; onReports: () => void; onArchived: () => void }) {
  return (
    <div className="flex items-center gap-1">
      <div className="min-w-0 flex-1">{children}</div>
      {pause}
      <button type="button" aria-label="Research reports" title="Research reports" onClick={onReports} className={TOOL}><FileText size={20} aria-hidden /></button>
      <button type="button" aria-label="Archived sessions" title="Archived sessions" onClick={onArchived} className={TOOL}><Archive size={20} aria-hidden /></button>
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

function Row({ session, fresh, held, now, onPress }: { session: SessionView; fresh: boolean; held: number; now: number; onPress: () => void }) {
  // One that ended well needs no word: the list is quiet, and what is not finished stands out.
  const quiet = session.state === 'done' && !session.needsLook;
  return (
    <button type="button" onClick={onPress} className="-mx-3 flex min-h-[60px] w-[calc(100%+24px)] items-center gap-3 rounded-xl px-3 py-2 text-left active:bg-ink-850">
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className={`line-clamp-2 break-words text-base leading-6 text-ink-100 ${fresh ? 'font-semibold' : ''}`}>{session.title}</span>
          <span className="shrink-0 text-[13px] tabular-nums text-ink-400">{ago(session.updatedAt, now)}</span>
        </span>
        <span className="flex items-center gap-2 text-[13px] leading-5 text-ink-400">{session.agent && <span className="flex shrink-0 items-center gap-1" title={agentName(session.agent)}><AgentMark agent={session.agent} size={14} /><span className="sr-only">{agentName(session.agent)}, </span></span>}<span className="truncate">{session.project}</span>{held > 0 && <span className="shrink-0 text-warn">{held} held</span>}{!quiet && <span className="shrink-0"><StateWord state={session.state} needsLook={session.needsLook} /></span>}</span>
      </span>
      {fresh && <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent"><span className="sr-only">New</span></span>}
    </button>
  );
}
