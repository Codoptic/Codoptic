'use client';

import { useHeld } from './useHeld';
import { Bell, BellOff, CalendarClock, MessagesSquare, Lock, Mic, Pause, Play, Plus, Settings2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { PictureButton, PictureTray } from '@/components/code-space/pictures/PictureTray';
import { usePictureDraft } from '@/components/code-space/pictures/pictureDraft';
import { FileButton, FileTray, useFileDraft } from './FileDraft';
import { useVoiceInput } from '@/components/code-space/voice/useVoiceInput';
import { VoiceBar } from '@/components/code-space/voice/VoiceBar';
import { Button, IconButton, Segmented, Switch } from '@/components/ui';
import { PHONE_MODELS } from '@/lib/remote/options';
import type { ActResult, HomeView, NeedView, PhoneSchedule } from '@/lib/remote/types';
import { confirmWithPasskey, lock, phoneTranscribe, send, usePhoneLine } from './connection';
import { Diagrams } from './DiagramViewer';
import { DecisionSheet } from './DecisionSheet';
import { canNotify, readAlerts, readPush, restore, saveAlerts, turnOff, turnOn, type Alerts, type PushState } from './notify';
import { ago, money, tokens, until, useNow } from './parts';
import { ChangesSheet } from './ChangesSheet';
import { addWords, RunScreen } from './RunScreen';
import { Away, useAway } from './Away';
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

const TABS = [
  { id: 'sessions', label: 'Sessions', icon: MessagesSquare },
  { id: 'new', label: 'New session', icon: Plus },
  { id: 'more', label: 'More', icon: Settings2 },
] as const;


export function PhoneApp() {
  const [place, setPlace] = useState<Place | null>(null);
  const [need, setNeed] = useState<NeedView | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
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
        <RunScreen key={place.run} run={run} feed={feed} needs={home?.needs.filter((item) => item.runId === place.run) ?? []} live={live} line={line} heardAt={heardAt} held={queue.held} onHold={queue.hold} onDiscard={queue.discard} onRetry={reconnect} onBack={() => (history.length > 1 ? history.back() : go({ tab: 'sessions', run: null }))} onGone={() => go({ tab: 'sessions', run: null }, true)} onNeed={setNeed} onSaid={done} onProject={(view) => run?.projectId && go({ tab: 'sessions', run: null, project: { id: run.projectId, name: run.project, view } })} />
      ) : place.project ? (
        <ProjectScreen project={place.project} line={line} heardAt={heardAt} onRetry={reconnect} onSaid={done} onView={(view) => go({ ...place, project: { ...place.project!, view } }, true)} onBack={() => (history.length > 1 ? history.back() : go({ tab: 'sessions', run: null }))} />
      ) : place.settings ? (
        <SettingsScreen page={place.settings} line={line} heardAt={heardAt} onRetry={reconnect} onSaid={done} onBack={() => (history.length > 1 ? history.back() : go({ tab: 'more', run: null }))} />
      ) : place.tab === 'new' ? (
        <NewSession live={live} full={Boolean(home?.access?.full)} line={line} heardAt={heardAt} onRetry={reconnect} onSaid={done} onBack={() => (history.length > 1 ? history.back() : go({ tab: 'sessions', run: null }))} onStarted={(id) => { go({ tab: 'sessions', run: null }, true); go({ tab: 'sessions', run: id }); }} />
      ) : (
        <div style={style} className="flex h-dvh flex-col bg-ink-950 pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
          <header className="flex shrink-0 items-center justify-between gap-3 px-5 pb-2 pt-[max(14px,env(safe-area-inset-top))]">
            <h1 className="text-[26px] font-bold leading-8 tracking-[-0.01em] text-ink-100">{TABS.find((item) => item.id === place.tab)!.label}</h1>
            <LineState line={line} heardAt={heardAt} onRetry={reconnect} />
          </header>
          <main className={`min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-6 pt-1 ${live || place.tab === 'more' ? '' : 'opacity-70'}`}>
            {place.tab === 'sessions' && <>
              <Away lines={away.lines} onDismiss={away.dismiss} onRun={(id) => go({ tab: 'sessions', run: id })} />
              <NotifyOffer notify={notify} onHow={() => go({ tab: 'more', run: null })} />
              {home ? <div className="space-y-6">
                {home.paused && <PauseAll paused live={live} onSaid={done} />}
                <Sessions home={home} heldBy={heldBy} pause={!home.paused && home.runs.some((run) => run.live) ? <PauseAll paused={false} live={live} onSaid={done} /> : undefined} onNeed={(need) => (need.yours ? go({ ...place, run: need.runId }) : setNeed(need))} onOpen={(session) => go({ ...place, run: session.runId })} onNew={() => go({ tab: 'new', run: null })} />
                <Schedules live={live} onSaid={done} onRun={(id) => go({ ...place, run: id })} />
                <Today home={home} />
              </div> : <Waiting onRetry={reconnect} />}
            </>}
            {place.tab === 'more' && <More notify={notify} access={home?.access} live={live} onSaid={done} onSettings={(settings) => go({ tab: 'more', run: null, settings })} onProject={(project) => go({ tab: 'sessions', run: null, project: { ...project, view: 'files' } })} />}
          </main>
          <nav aria-label="Main" className="grid shrink-0 grid-cols-3 border-t border-ink-700 bg-ink-900 pb-[env(safe-area-inset-bottom)]">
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
      {waiting && <DecisionSheet need={waiting} live={live} onClose={() => setNeed(null)} onDone={done} onChanges={() => setReading(waiting.runId)} />}
      {reading && <ChangesSheet runId={reading} canSay={home?.runs.find((item) => item.runId === reading)?.canSay ?? false} live={live} onClose={() => setReading(null)} onSaid={done} />}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+8.5rem)] z-50 flex justify-center px-5">
        {said && <p className="rounded-full bg-ink-100 px-4 py-2 text-sm font-medium text-ink-950 shadow-lg">{said}</p>}
      </div>
    </>
  );
}

function Today({ home: { today } }: { home: HomeView }) {
  if (!today.runs) return null;
  return <p className="text-[13px] leading-5 text-ink-400">Today: {today.turns} {today.turns === 1 ? 'turn' : 'turns'}, {tokens(today.tokens)} tokens{today.usd > 0 ? `, about ${money(today.usd)} (estimate)` : ''}.</p>;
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

const LAST_WORDS: Record<string, string> = { running: 'running', finished: 'finished', stopped: 'stopped', failed: 'failed', skipped: 'skipped', missed: 'missed', unchanged: 'skipped, nothing had changed' };

/** Work that starts by itself. Folded away, and absent when there is none. */
function Schedules({ live, onSaid, onRun }: { live: boolean; onSaid: (result: ActResult) => void; onRun: (id: string) => void }) {
  const now = useNow();
  const [list, setList] = useState<PhoneSchedule[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => fetch('/api/phone/schedules').then((answer) => (answer.ok ? answer.json() : Promise.reject(new Error('The schedules did not arrive.')))).then((value: { schedules: PhoneSchedule[] }) => { setFailed(false); setList(value.schedules); }, () => setFailed(true)), []);
  useEffect(() => void load(), [load]);
  const press = async (item: PhoneSchedule, body: Record<string, unknown>) => {
    setBusy(item.id);
    onSaid(await send('act', { ...body, id: item.id }));
    await load();
    setBusy(null);
  };
  if (failed && !list.length) return (
    <p role="alert" className="flex flex-wrap items-center gap-x-3 text-sm leading-5 text-danger">Your schedules could not be loaded.<button type="button" onClick={() => void load()} className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-4">Try again</button></p>
  );
  if (!list.length) return null;
  const on = list.filter((item) => item.on);
  return (
    <details className="rounded-2xl border border-ink-700">
      <summary className="flex min-h-14 cursor-pointer items-center gap-3 px-4">
        <CalendarClock size={20} aria-hidden className="shrink-0 text-ink-400" />
        <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium text-ink-100">Schedules</span><span className="block truncate text-[13px] text-ink-400">{on[0]?.nextRunAt ? `Next: ${on[0].name}, ${until(on[0].nextRunAt, now)}` : 'All are off'}</span></span>
      </summary>
      <ul className="divide-y divide-ink-700 border-t border-ink-700 px-4">
        {list.map((item) => (
          <li key={item.id} className="flex items-center gap-2 py-3">
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 break-words text-[15px] leading-5 text-ink-100">{item.name}</span>
              <span className="block text-[13px] leading-[18px] text-ink-400">{item.project}. {item.when}.</span>
              {item.lastRunAt && <button type="button" disabled={!item.lastRunId} onClick={() => item.lastRunId && onRun(item.lastRunId)} className="min-h-11 text-left text-[13px] text-ink-300 underline-offset-2 enabled:underline">Last: {LAST_WORDS[item.lastResult ?? ''] ?? 'ran'}, {ago(item.lastRunAt, now)}</button>}
            </span>
            <IconButton icon={Play} label={`Start ${item.name} now`} tip="Start now" tone="go" className="!h-11 !w-11" disabled={!live || item.running || busy !== null} busy={busy === item.id} onClick={() => void press(item, { do: 'run_schedule' })} />
            <button type="button" role="switch" aria-checked={item.on} aria-label={`${item.name} is ${item.on ? 'on' : 'off'}`} disabled={!live || busy !== null} onClick={() => void press(item, { do: 'schedule', on: !item.on })} className="flex h-11 w-14 shrink-0 items-center justify-center disabled:opacity-50"><span className={`flex h-7 w-12 items-center rounded-full p-0.5 transition-colors ${item.on ? 'bg-accent' : 'bg-ink-600'}`}><span className={`h-6 w-6 rounded-full bg-ink-950 transition-transform ${item.on ? 'translate-x-5' : ''}`} /></span></button>
          </li>
        ))}
      </ul>
    </details>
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
        <Button className="min-h-11" onClick={later}>Not now</Button>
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
      {access?.possible && <Access full={access.full} live={live} onSaid={onSaid} />}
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
