'use client';

import { useHeld } from './useHeld';
import { Bell, BellOff, Bot, ChartNoAxesColumn, ChevronRight, MessagesSquare, Lock, Mic, Pause, Play, Plus, Settings2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { PictureButton, PictureTray } from '@/components/code-space/pictures/PictureTray';
import { usePictureDraft } from '@/components/code-space/pictures/pictureDraft';
import { FileButton, FileTray, useFileDraft } from './FileDraft';
import { useVoiceInput } from '@/components/code-space/voice/useVoiceInput';
import { VoiceBar } from '@/components/code-space/voice/VoiceBar';
import { Button, IconButton, Segmented, Switch } from '@/components/ui';
import { PHONE_MODELS } from '@/lib/remote/options';
import type { ActResult, HomeView, NeedView } from '@/lib/remote/types';
import { confirmWithPasskey, lock, phoneTranscribe, send, usePhoneLine } from './connection';
import { TicScreen } from '@/components/tic/TicScreen';
import { Diagrams } from './DiagramViewer';
import { DecisionSheet } from './DecisionSheet';
import { canNotify, readAlerts, readPush, restore, saveAlerts, turnOff, turnOn, type Alerts, type PushState } from './notify';
import { money, tokens, until } from './parts';
import { ChangesSheet } from './ChangesSheet';
import { ReviewSheet, startPhoneReview } from './ReviewSheet';
import { addWords, RunScreen } from './RunScreen';
import { Away, useAway } from './Away';
import { ScheduleLink } from './settings/SchedulesPage';
import { addressOf, placeFrom, type Place, type SettingsPage, type Tab } from './place';
import { Projects } from './project/Projects';
import { ProjectScreen } from './project/ProjectScreen';
import { SettingsLinks, SettingsScreen } from './settings/SettingsScreen';
import { useDraft } from './useDraft';
import { useVisibleView, visibleStyle } from './viewport';
import { LineState, Waiting } from './parts';
import { Sessions } from './Sessions';
import { Access } from './Access';
import { NewSession } from './NewSession';
import { NeedsYouLink, NeedsYouSheet } from './NeedsYou';
import { ReportsSheet } from './Reports';

const TABS = [
  { id: 'tic', label: 'Tic', icon: Bot },
  { id: 'sessions', label: 'Sessions', icon: MessagesSquare },
  { id: 'new', label: 'New session', icon: Plus },
  { id: 'more', label: 'More', icon: Settings2 },
] as const;


export function PhoneApp() {
  const [place, setPlace] = useState<Place | null>(null);
  const [need, setNeed] = useState<NeedView | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [needsOpen, setNeedsOpen] = useState(false);
  const [reportsOpen, setReportsOpen] = useState(false);
  const [ticPick, setTicPick] = useState<string | undefined>(undefined);
  const notify = useNotify();
  const away = useAway();

  useEffect(() => {
    const read = () => setPlace(placeFrom(location.search));
    read();
    window.addEventListener('popstate', read);
    // A tapped notification changes the place of the page already open, so nothing typed in it is lost.
    const opened = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; path?: unknown } | null;
      if (data?.type !== 'open' || typeof data.path !== 'string' || !data.path.startsWith('/phone')) return;
      history.pushState(null, '', data.path);
      read();
    };
    navigator.serviceWorker?.addEventListener('message', opened);
    void navigator.serviceWorker?.register('/sw.js').catch(() => undefined);
    return () => {
      window.removeEventListener('popstate', read);
      navigator.serviceWorker?.removeEventListener('message', opened);
    };
  }, []);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), 5_000);
    return () => clearTimeout(timer);
  }, [said]);

  const go = useCallback((next: Place, replace = false) => {
    if (replace) history.replaceState(null, '', addressOf(next));
    else history.pushState(null, '', addressOf(next));
    setPlace(next);
  }, []);
  const { line, heardAt, home: latest, feed, reconnect } = usePhoneLine(place?.run ?? null);
  const style = visibleStyle(useVisibleView());
  // An answered request goes at once, not when the Mac's next list arrives.
  const [answered, setAnswered] = useState<readonly string[]>([]);
  const home = useMemo(() => latest && { ...latest, needs: latest.needs.filter((item) => !answered.includes(item.id)) }, [latest, answered]);
  const live = line === 'live';
  // Answered somewhere else: the sheet closes by itself, so nobody decides something that is over.
  const waiting = need && home?.needs.find((item) => item.id === need.id);
  useEffect(() => {
    if (need && home && !waiting) {
      setNeed(null);
      setSaid((now) => now ?? 'That was already answered.');
    }
  }, [need, home, waiting]);

  // The conversation went on in a later run, started on the Mac or by itself: the screen goes with it.
  const at = place?.run ? home?.runs.find((item) => item.runId === place.run) : undefined;
  const newest = at && home?.sessions.find((session) => session.sessionId === at.sessionId)?.runId;
  useEffect(() => {
    if (place && newest && newest !== place.run) go({ ...place, run: newest }, true);
  }, [place, newest, go]);

  const done = (result: ActResult) => {
    setSaid(result.said);
    if (need && result.ok) setAnswered((ids) => [...ids, need.id].slice(-50));
    setNeed(null);
    // The conversation went on in a new run: follow it.
    if (result.ok && result.runId && place?.run && result.runId !== place.run) go({ ...place, run: result.runId });
  };
  // Held messages belong to the app: they go for any session once the line is back, not only while its screen is open.
  const queue = useHeld(live, done);
  const heldBy = useMemo(() => queue.held.reduce<Record<string, number>>((count, item) => ({ ...count, [item.sessionId]: (count[item.sessionId] ?? 0) + 1 }), {}), [queue.held]);

  if (!place) return <div className="h-dvh bg-ink-950" />;
  const run = place.run ? (home?.runs.find((item) => item.runId === place.run) ?? null) : null;
  return (
    <>
      {place.run && feed ? (
        <RunScreen key={place.run} run={run} feed={feed} needs={home?.needs.filter((item) => item.runId === place.run) ?? []} live={live} line={line} heardAt={heardAt} held={queue.held} onHold={queue.hold} onDiscard={queue.discard} onRetry={reconnect} onBack={() => (history.length > 1 ? history.back() : go({ tab: 'sessions', run: null }))} onGone={() => go({ tab: 'sessions', run: null }, true)} onNeed={setNeed} onSaid={done} onGo={go} />
      ) : place.project ? (
        <ProjectScreen project={place.project} line={line} heardAt={heardAt} onRetry={reconnect} onSaid={done} onView={(view) => go({ ...place, project: { ...place.project!, view } }, true)} onBack={() => (history.length > 1 ? history.back() : go({ tab: 'sessions', run: null }))} />
      ) : place.settings ? (
        <SettingsScreen page={place.settings} line={line} heardAt={heardAt} onRetry={reconnect} onSaid={done} onBack={() => (history.length > 1 ? history.back() : go({ tab: 'more', run: null }))} />
      ) : place.tab === 'new' ? (
        <NewSession live={live} full={Boolean(home?.access?.full)} policy={home?.access?.policy ?? 'auto'} line={line} heardAt={heardAt} onRetry={reconnect} onSaid={done} onBack={() => (history.length > 1 ? history.back() : go({ tab: 'sessions', run: null }))} onStarted={(id) => { go({ tab: 'sessions', run: null }, true); go({ tab: 'sessions', run: id }); }} onReview={setReviewId} />
      ) : (
        <div style={style} className="flex h-dvh flex-col bg-ink-950 pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
          {place.tab !== 'tic' && <header className="flex shrink-0 items-center justify-between gap-3 px-5 pb-2 pt-[max(14px,env(safe-area-inset-top))]">
            <h1 className="text-[26px] font-bold leading-8 tracking-[-0.01em] text-ink-100">{TABS.find((item) => item.id === place.tab)!.label}</h1>
            <span className="flex items-center gap-1">
              <LineState line={line} heardAt={heardAt} onRetry={reconnect} />
              {place.tab === 'sessions' && <IconButton icon={ChartNoAxesColumn} label="Analytics" tip="Analytics" className="!h-11 !w-11 shrink-0" onClick={() => go({ tab: 'more', run: null, settings: 'analytics' })} />}
            </span>
          </header>}
          {place.tab === 'tic' ? (
            <main className="flex min-h-0 flex-1 flex-col">
              <TicScreen endpoint="/api/phone/tic" live={live} transcribe={phoneTranscribe} onUnauthorised={() => location.reload()} confirm={confirmWithPasskey} initialTic={ticPick} className="min-h-0 flex-1" />
            </main>
          ) : (
          <main className={`min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-6 pt-1 ${live || place.tab === 'more' ? '' : 'opacity-70'}`}>
            <NewVersion build={home?.build} />
            {place.tab === 'sessions' && <>
              <Away lines={away.lines} onDismiss={away.dismiss} onRun={(id) => go({ tab: 'sessions', run: id })} />
              <NeedsYouLink refreshKey={home} onOpen={() => setNeedsOpen(true)} />
              <NotifyOffer notify={notify} onHow={() => go({ tab: 'more', run: null })} />
              {home ? <div className="space-y-6">
                {home.paused && <PauseAll paused live={live} onSaid={done} />}
                <Sessions home={home} heldBy={heldBy} pause={!home.paused && home.runs.some((run) => run.live) ? <PauseAll paused={false} live={live} onSaid={done} /> : undefined} onNeed={(need) => (need.yours ? go({ ...place, run: need.runId }) : setNeed(need))} onOpen={(session) => go({ ...place, run: session.runId })} onNew={() => go({ tab: 'new', run: null })} />
                <ScheduleLink onOpen={() => go({ tab: 'more', run: null, settings: 'schedules' })} />
                <Today home={home} onOpen={() => go({ tab: 'more', run: null, settings: 'analytics' })} />
              </div> : <Waiting onRetry={reconnect} />}
            </>}
            {place.tab === 'more' && <More notify={notify} access={home?.access} live={live} onSaid={done} onSettings={(settings) => go({ tab: 'more', run: null, settings })} onProject={(project) => go({ tab: 'sessions', run: null, project: { ...project, view: 'files' } })} />}
          </main>
          )}
          <nav aria-label="Main" className="grid shrink-0 grid-cols-4 border-t border-ink-700 bg-ink-900 pb-[env(safe-area-inset-bottom)]">
            {TABS.map(({ id, label, icon: Icon }) => {
              const on = id === place.tab;
              const count = id === 'sessions' ? (home?.needs.length ?? 0) : 0;
              return (
                <button key={id} type="button" aria-current={on ? 'page' : undefined} onClick={() => go({ tab: id, run: null })} className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[13px] leading-4 ${on ? 'font-semibold text-accent' : 'text-ink-400'}`}>
                  <span className="relative"><Icon size={22} strokeWidth={on ? 2.2 : 1.8} aria-hidden />{count > 0 && <span aria-label={`${count} waiting for you`} className="absolute -right-3 -top-1.5 min-w-[18px] rounded-full bg-warn px-1 text-center text-[13px] font-bold leading-[18px] text-on-accent">{count}</span>}</span>
                  {label}
                </button>
              );
            })}
          </nav>
        </div>
      )}
      {waiting && <DecisionSheet need={waiting} live={live} onClose={() => setNeed(null)} onDone={done} onChanges={() => setReading(waiting.runId)} onReview={() => { void startPhoneReview({ runId: waiting.runId }).then((started) => { if ('id' in started) setReviewId(started.id); else setSaid(started.error); }); }} />}
      {reading && <ChangesSheet runId={reading} canSay={home?.runs.find((item) => item.runId === reading)?.canSay ?? false} live={live} onClose={() => setReading(null)} onSaid={done} onReview={(id) => { setReading(null); setReviewId(id); }} />}
      {reviewId && <ReviewSheet id={reviewId} onClose={() => setReviewId(null)} />}
      {needsOpen && <NeedsYouSheet home={home} onClose={() => setNeedsOpen(false)} onDecide={(item) => setNeed(item)} onOpenRun={(run) => go({ tab: 'sessions', run })} onOpenTic={(ticId) => { setTicPick(ticId); go({ tab: 'tic', run: null }); }} onOpenReview={(id) => setReviewId(id)} onOpenReports={() => setReportsOpen(true)} />}
      {reportsOpen && <ReportsSheet onClose={() => setReportsOpen(false)} />}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+0.5rem)] z-50 flex justify-center px-5">
        {said && <p className="rounded-full bg-ink-100 px-4 py-2 text-sm font-medium text-ink-950 shadow-lg">{said}</p>}
      </div>
    </>
  );
}

/** An app left open on a phone keeps the screens it was loaded with: once the Mac runs a newer build, offer to load it. */
export function NewVersion({ build }: { build?: string }) {
  const [loaded, setLoaded] = useState('');
  if (build && !loaded) setLoaded(build);
  if (!build || build === loaded) return null;
  return (
    <div role="status" className="mb-4 flex items-center gap-3 rounded-2xl border border-accent/60 bg-accent/10 py-2 pl-4 pr-2">
      <p className="min-w-0 flex-1 text-[15px] leading-5 text-ink-100">Codoptic was updated on your Mac.</p>
      <Button tone="go" filled className="min-h-11" onClick={() => window.location.reload()}>Update</Button>
    </div>
  );
}

/** Today's use in one line, which opens the full history. */
function Today({ home: { today }, onOpen }: { home: HomeView; onOpen: () => void }) {
  if (!today.runs) return null;
  return <button type="button" onClick={onOpen} className="flex min-h-11 w-full items-center justify-between gap-3 text-left text-[13px] leading-5 text-ink-400 active:text-ink-200"><span>Today: {today.turns} {today.turns === 1 ? 'turn' : 'turns'}, {tokens(today.tokens)} tokens{today.usd > 0 ? `, about ${money(today.usd)} (estimate)` : ''}.</span><ChevronRight size={18} aria-hidden className="shrink-0 text-ink-500" /></button>;
}

/** One switch for every run and schedule. Shown while something runs, and for as long as everything is held. */
function PauseAll({ paused, live, onSaid }: { paused: boolean; live: boolean; onSaid: (result: ActResult) => void }) {
  const [busy, setBusy] = useState(false);
  const press = async () => {
    setBusy(true);
    onSaid(await send('act', { do: 'pause', paused: !paused }));
    setBusy(false);
  };
  if (!paused) return <IconButton icon={Pause} label="Pause everything" tip="Pause everything" tone="warn" className="!h-11 !w-11 shrink-0" disabled={!live || busy} onClick={() => void press()} />;
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-warn/60 bg-warn/10 py-2 pl-4 pr-2">
      <p className="min-w-0 flex-1 text-[15px] leading-5 text-ink-100">Every session and schedule is paused.</p>
      <Button icon={Play} tone="go" filled className="min-h-11" busy={busy} disabled={!live} onClick={() => void press()}>Carry on</Button>
    </div>
  );
}

interface Notify { push: PushState | null; able: 'yes' | 'install' | 'no'; busy: boolean; error: string | null; toggle: () => void }

function useNotify(): Notify {
  const [push, setPush] = useState<PushState | null>(null);
  const [able, setAble] = useState<Notify['able']>('yes');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setAble(canNotify());
    void readPush().then(async (state) => setPush(state && { ...state, on: await restore(state) }));
  }, []);
  const toggle = () => {
    if (!push) return;
    setBusy(true);
    setError(null);
    (push.on ? turnOff() : turnOn(push.key))
      .then((on) => setPush({ ...push, on }), (problem) => setError(problem instanceof Error ? problem.message : 'That did not work.'))
      .finally(() => setBusy(false));
  };
  return { push, able, busy, error, toggle };
}

/** Offered where people look first, until it is on. "Not now" is remembered on this phone. */
function NotifyOffer({ notify: { push, able, busy, error, toggle }, onHow }: { notify: Notify; onHow: () => void }) {
  const [hidden, setHidden] = useState(true);
  useEffect(() => setHidden(localStorage.getItem('codoptic:phone-notify-later') === '1'), []);
  if (hidden || !push || push.on || able === 'no') return null;
  const later = () => {
    localStorage.setItem('codoptic:phone-notify-later', '1');
    setHidden(true);
  };
  return (
    <section aria-label="Notifications" className="mb-6 space-y-3 border-b border-ink-700 pb-5">
      <p className="flex gap-3 text-[15px] leading-[22px] text-ink-200"><Bell size={20} aria-hidden className="mt-0.5 shrink-0 text-accent" />Notifications are off, so this phone stays quiet when a session needs you.</p>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex gap-3">
        <Button tone="go" filled className="min-h-11 flex-1" busy={busy} onClick={able === 'yes' ? toggle : onHow}>{able === 'yes' ? 'Turn on' : 'Show me how'}</Button>
        <IconButton icon={X} className="!h-11 !w-11" label="Not now" tip="Not now" onClick={later} />
      </div>
    </section>
  );
}

const NEWS = [
  { key: 'needs', label: 'Needs you', hint: 'An approval, a question or changes to review.' },
  { key: 'done', label: 'Finished', hint: 'The work ends.' },
  { key: 'stuck', label: 'Stuck', hint: 'The model has not answered for a while.' },
] as const;

/** Which kinds of news this phone is pushed. All on until the person turns one off. */
function Alerts({ live, able }: { live: boolean; able: Notify['able'] }) {
  const [alerts, setAlerts] = useState<Alerts | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void readAlerts().then(setAlerts), []);
  const change = (key: keyof Alerts, on: boolean) => {
    if (!alerts) return;
    const next = { ...alerts, [key]: on };
    setAlerts(next);
    setError(null);
    saveAlerts(next).then(setAlerts, (problem: Error) => { setAlerts(alerts); setError(problem.message); });
  };
  return (
    <section aria-labelledby="news" className="space-y-3">
      <h2 id="news" className="text-base font-semibold text-ink-100">Push me about</h2>
      {NEWS.map(({ key, label, hint }) => (
        <Switch key={key} label={label} hint={hint} checked={alerts?.[key] ?? true} disabled={!live || !alerts} onChange={(on) => change(key, on)} />
      ))}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </section>
  );
}

function More({ notify: { push, able, busy, error, toggle }, access, live, onSaid, onSettings, onProject }: { notify: Notify; access: HomeView['access'] | undefined; live: boolean; onSaid: (result: ActResult) => void; onSettings: (page: SettingsPage) => void; onProject: (project: { id: string; name: string }) => void }) {
  const [theme, setTheme] = useState<'system' | 'light' | 'dark'>('system');
  useEffect(() => {
    const saved = localStorage.getItem('codoptic:phone-theme');
    setTheme(saved === 'light' || saved === 'dark' ? saved : 'system');
  }, []);
  const choose = (next: 'system' | 'light' | 'dark') => {
    setTheme(next);
    if (next === 'system') localStorage.removeItem('codoptic:phone-theme');
    else localStorage.setItem('codoptic:phone-theme', next);
    document.documentElement.dataset.theme = next === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : next;
  };
  return (
    <div className="space-y-8 pt-1">
      <button type="button" onClick={() => onSettings('analytics')} className="flex min-h-16 w-full items-center gap-3.5 rounded-2xl border border-ink-700 px-4 text-left active:bg-ink-850">
        <ChartNoAxesColumn size={24} aria-hidden className="shrink-0 text-accent" />
        <span className="min-w-0 flex-1 py-2"><span className="block text-base font-semibold leading-6 text-ink-100">Analytics</span><span className="block truncate text-sm leading-5 text-ink-400">What you and your agents used</span></span>
        <ChevronRight size={20} aria-hidden className="shrink-0 text-ink-500" />
      </button>
      <Access full={Boolean(access?.full)} policy={access?.policy ?? 'auto'} possible={access?.possible ?? true} live={live} onSaid={onSaid} />
      <Projects onOpen={onProject} />
      <section aria-labelledby="settings" className="space-y-3">
        <h2 id="settings" className="text-base font-semibold text-ink-100">Settings</h2>
        <SettingsLinks onOpen={onSettings} />
      </section>
      <Diagrams />
      <section aria-labelledby="notify" className="space-y-3">
        <h2 id="notify" className="text-base font-semibold text-ink-100">Notifications</h2>
        <p className="text-sm leading-5 text-ink-300">Hear when a session needs you, finishes or gets stuck. The text is encrypted for this phone.</p>
        {able === 'install' && <p className="text-sm leading-5 text-ink-200">On an iPhone, first add Codoptic to your home screen: tap Share, then Add to Home Screen. Open it from there and come back here.</p>}
        {able === 'no' && <p className="text-sm leading-5 text-ink-200">This browser cannot show them. Use Chrome or Safari, or the ntfy and email alerts.</p>}
        {able === 'yes' && <Button icon={push?.on ? BellOff : Bell} tone={push?.on ? 'plain' : 'go'} filled className="min-h-12 w-full !text-base" busy={busy} disabled={!push} onClick={toggle}>{push?.on ? 'Turn notifications off' : 'Turn notifications on'}</Button>}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {push?.on && <Alerts live={live} able={able} />}
      </section>
      <section aria-labelledby="look" className="space-y-3">
        <h2 id="look" className="text-base font-semibold text-ink-100">Appearance</h2>
        <Segmented label="Theme" value={theme} options={[{ id: 'system', label: 'System' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }]} onChange={choose} className="w-full" />
      </section>
      <section aria-labelledby="access" className="space-y-3">
        <h2 id="access" className="text-base font-semibold text-ink-100">This phone</h2>
        <p className="text-sm leading-5 text-ink-300">Paired as {push?.name ?? 'a phone'}. It locks after 30 minutes without use. Remove it on your Mac under Settings, then Phone. Browser and Mac app settings stay on your Mac.</p>
        <Button icon={Lock} className="min-h-12 w-full !text-base" onClick={() => void lock()}>Lock now</Button>
      </section>
    </div>
  );
}
