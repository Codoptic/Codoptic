'use client';

import { Play, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { describeTiming, type Timing } from '@/lib/code-space/runtime/schedules/timing';
import { Button, IconButton, Switch } from '@/components/ui';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { Field, field } from '@/components/ui/Field';
import { RESEARCH_TOPICS_MAX, type BriefPreference, type Routine, type RoutineChannel, type RoutineRun, type TicProfile, type TicSettings, type Watch } from '@/lib/tic/types';
import { CHANNEL_WORDS, failureWords, isClock, OUTCOME_WORDS, watchWords, whenOf } from './labels';
import { EmptyNote, Heading, type Act } from './shared';

export interface RoutinesPanelProps {
  tic: TicProfile;
  routines: Routine[];
  watches?: Watch[];
  history: RoutineRun[];
  live: boolean;
  act: Act;
  /** Where results can go: the app, and each outside channel that is set up. Only these are offered. */
  channels?: RoutineChannel[];
  /** The research digest setting: null while it is off. */
  research?: TicSettings['research'];
  /** Reasons given for thumbs-down on morning briefs, passed to the next brief until cleared. */
  briefPreferences?: BriefPreference[];
}

/** Routines Tic runs by itself, the research digest, the morning brief's preferences, the watches, what they last did, and a form to add one. */
export function RoutinesPanel({ tic, routines, watches = [], history, live, act, channels = ['app'], research = null, briefPreferences = [] }: RoutinesPanelProps) {
  const [adding, setAdding] = useState(false);
  const now = Date.now();
  const own = routines.filter((routine) => routine.kind !== 'research');
  return (
    <div className="space-y-6">
      {adding ? (
        <RoutineForm tic={tic} act={act} channels={channels} onDone={() => setAdding(false)} onCancel={() => setAdding(false)} />
      ) : (
        <Button icon={Plus} tone="go" filled className="min-h-11 w-full justify-center" disabled={!live} onClick={() => setAdding(true)}>Add a routine</Button>
      )}
      {own.length === 0 ? (
        <EmptyNote>Nothing runs by itself yet. Try: “Every weekday at 8, tell me what needs me.”</EmptyNote>
      ) : (
        <ul aria-label="Routines" className="space-y-3">
          {own.map((routine) => <RoutineRow key={routine.id} tic={tic} routine={routine} now={now} live={live} act={act} channels={channels} />)}
        </ul>
      )}
      <ResearchSection tic={tic} research={research} live={live} act={act} />
      <BriefPreferences tic={tic} preferences={briefPreferences} live={live} act={act} />
      <section aria-labelledby="watch-list" className="space-y-3">
        <Heading id="watch-list">Watches</Heading>
        {watches.length === 0 ? (
          <EmptyNote>Nothing is watched yet. Try: “Let me know if Sam emails.”</EmptyNote>
        ) : (
          <ul aria-label="Watches" className="space-y-3">
            {watches.map((watch) => <WatchRow key={watch.id} tic={tic} watch={watch} now={now} live={live} act={act} />)}
          </ul>
        )}
      </section>
      {history.length > 0 && (
        <section aria-labelledby="recent-runs" className="space-y-2">
          <Heading id="recent-runs">Recent runs</Heading>
          <ul className="flex flex-wrap gap-2">
            {history.slice(0, 12).map((run, index) => (
              <li key={`${run.routineId}-${run.at}-${index}`} className="rounded-full border border-ink-600 px-3 py-1 text-[13px] leading-5 text-ink-200">
                <span className="font-medium text-ink-100">{run.title}</span>
                {' · '}
                <span className={run.outcome === 'failed' ? 'font-semibold text-danger' : run.outcome === 'missed' ? 'text-warn' : ''}>{OUTCOME_WORDS[run.outcome]}</span>
                {' · '}
                {whenOf(run.at, now)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function RoutineRow({ tic, routine, now, live, act, channels }: { tic: TicProfile; routine: Routine; now: number; live: boolean; act: Act; channels: RoutineChannel[] }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (action: Parameters<Act>[0]) => {
    setBusy(true);
    const reply = await act(action);
    setBusy(false);
    setProblem(reply.ok ? null : reply.error);
    return reply;
  };
  const next = !routine.enabled ? 'Off' : routine.nextAt ? `Next ${whenOf(routine.nextAt, now)}` : 'No next time';
  const failure = failureWords(routine);
  // The saved choice stays visible even when that channel is no longer set up.
  const current = routine.channel ?? 'all';
  const options = channels.includes(current) ? channels : [...channels, current];
  return (
    <li className="rounded-2xl border border-ink-700 p-3.5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="break-words text-base font-medium leading-6 text-ink-100">{routine.title}</p>
          <p className="text-sm leading-5 text-ink-300">{describeTiming(routine.timing)}{routine.kind === 'reminder' ? ' · Reminder only' : ''}</p>
          <p className="text-[13px] leading-5 text-ink-400">{next}</p>
          {failure && <p role="alert" className={`mt-1 break-words text-[13px] leading-5 ${routine.enabled ? 'text-warn' : 'text-danger'}`}>{failure}</p>}
          {channels.length > 1 && (
            <label className="mt-2 flex items-center gap-2 text-[13px] leading-5 text-ink-300">
              <span className="shrink-0">Send results to</span>
              <select aria-label={`Send results of ${routine.title} to`} value={current} disabled={!live || busy} onChange={(event) => void run({ do: 'routine.channel', tic: tic.id, id: routine.id, channel: event.target.value as RoutineChannel })} className={`${field} min-h-11 min-w-0 flex-1`}>
                {options.map((option) => <option key={option} value={option}>{channels.includes(option) ? CHANNEL_WORDS[option] : `${CHANNEL_WORDS[option]} (not set up)`}</option>)}
              </select>
            </label>
          )}
        </div>
        <div className="shrink-0">
          <Switch label="On" checked={routine.enabled} disabled={!live || busy} onChange={(enabled) => void run({ do: 'routine.enable', tic: tic.id, id: routine.id, enabled })} />
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-end gap-1">
        {confirm ? (
          <>
            <span className="mr-auto text-[15px] text-ink-200">Remove this routine?</span>
            <Button className="min-h-11" onClick={() => setConfirm(false)} disabled={busy}>Keep it</Button>
            <Button tone="stop" filled className="min-h-11" busy={busy} onClick={() => void run({ do: 'routine.remove', tic: tic.id, id: routine.id })}>Remove</Button>
          </>
        ) : (
          <>
            <IconButton icon={Play} label={`Run ${routine.title} now`} tip="Run now" tone="go" className="!h-11 !w-11" disabled={!live || busy} onClick={() => void run({ do: 'routine.run', tic: tic.id, id: routine.id })} />
            <IconButton icon={Trash2} label={`Remove ${routine.title}`} tip="Remove" tone="stop" className="!h-11 !w-11" disabled={!live || busy} onClick={() => setConfirm(true)} />
          </>
        )}
      </div>
      {problem && <p role="alert" className="mt-2 text-[13px] text-danger">{problem}</p>}
    </li>
  );
}

/** One watch: what it looks for, when it was last checked, any failure, and a remove that asks first. */
function WatchRow({ tic, watch, now, live, act }: { tic: TicProfile; watch: Watch; now: number; live: boolean; act: Act }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    const reply = await act({ do: 'watch.remove', tic: tic.id, id: watch.id });
    setBusy(false);
    setProblem(reply.ok ? null : reply.error);
  };
  const minutes = Math.round(watch.intervalMs / 60_000);
  const checked = watch.lastCheckedAt === null ? 'Not checked yet' : `Checked ${whenOf(watch.lastCheckedAt, now)}`;
  return (
    <li className="rounded-2xl border border-ink-700 p-3.5">
      <div className="min-w-0">
        <p className="break-words text-base font-medium leading-6 text-ink-100">{watch.title}</p>
        <p className="break-words text-sm leading-5 text-ink-300">{watchWords(watch)}</p>
        <p className="text-[13px] leading-5 text-ink-400">{`Every ${minutes} min · ${checked}${watch.enabled ? '' : ' · Off'}`}</p>
        {watch.error && <p role="alert" className="mt-1 break-words text-[13px] leading-5 text-danger">{`Last check failed: ${watch.error}. Trying again.`}</p>}
        {watch.held && watch.held.length > 0 && <p className="text-[13px] leading-5 text-warn">Held until quiet hours end.</p>}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-end gap-1">
        {confirm ? (
          <>
            <span className="mr-auto text-[15px] text-ink-200">Stop this watch?</span>
            <Button className="min-h-11" onClick={() => setConfirm(false)} disabled={busy}>Keep it</Button>
            <Button tone="stop" filled className="min-h-11" busy={busy} disabled={!live} onClick={() => void remove()}>Remove</Button>
          </>
        ) : (
          <IconButton icon={Trash2} label={`Remove watch ${watch.title}`} tip="Remove" tone="stop" className="!h-11 !w-11" disabled={!live || busy} onClick={() => setConfirm(true)} />
        )}
      </div>
      {problem && <p role="alert" className="mt-2 text-[13px] text-danger">{problem}</p>}
    </li>
  );
}

type Repeat = 'daily' | 'weekdays' | 'weekly' | 'every' | 'once';
const REPEATS: ReadonlyArray<{ id: Repeat; label: string }> = [
  { id: 'daily', label: 'Every day at a time' },
  { id: 'weekdays', label: 'Weekdays at a time' },
  { id: 'weekly', label: 'Once a week' },
  { id: 'every', label: 'Every few hours' },
  { id: 'once', label: 'Once, on a date' },
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ONCE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** Turns the form's words into a timing the schedule accepts, or says what is missing. */
export function timingFrom(repeat: Repeat, time: string, day: number, hours: number, onceAt: string): Timing | string {
  if (repeat === 'every') return Number.isInteger(hours) && hours >= 1 && hours <= 24 ? { kind: 'every', minutes: hours * 60 } : 'Give the hours as a whole number from 1 to 24.';
  if (repeat === 'once') return ONCE.test(onceAt) ? { kind: 'once', at: onceAt } : 'Pick the date and time.';
  if (!isClock(time)) return 'Give the time as HH:MM.';
  if (repeat === 'weekly') return { kind: 'weekly', day, time };
  return { kind: repeat === 'weekdays' ? 'weekdays' : 'daily', time };
}

function RoutineForm({ tic, act, channels, onDone, onCancel }: { tic: TicProfile; act: Act; channels: RoutineChannel[]; onDone: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState('');
  const [instruction, setInstruction] = useState('');
  const [repeat, setRepeat] = useState<Repeat>('daily');
  const [time, setTime] = useState('08:00');
  const [day, setDay] = useState(1);
  const [hours, setHours] = useState(4);
  const [onceAt, setOnceAt] = useState('');
  const [reminder, setReminder] = useState(false);
  const [channel, setChannel] = useState<RoutineChannel>('all');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const timing = timingFrom(repeat, time, day, hours, onceAt);
  const sentence = typeof timing === 'string' ? null : describeTiming(timing);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (typeof timing === 'string') { setProblem(timing); return; }
    setBusy(true);
    setProblem(null);
    const reply = await act({ do: 'routine.create', tic: tic.id, title: title.trim(), instruction: instruction.trim(), timing, reminder: reminder || undefined, ...(channel === 'all' ? {} : { channel }) });
    setBusy(false);
    if (reply.ok) onDone();
    else setProblem(reply.error);
  };

  return (
    <form onSubmit={(event) => void submit(event)} aria-label="New routine" className="space-y-4 rounded-2xl border border-ink-700 p-4">
      <Heading id="new-routine">New routine</Heading>
      <Field label="Name">
        <input value={title} maxLength={80} required onChange={(event) => setTitle(event.target.value)} placeholder="Morning check" className={`${field} min-h-11`} />
      </Field>
      <Field label="What should Tic do?">
        <textarea value={instruction} maxLength={2000} required rows={3} onChange={(event) => setInstruction(event.target.value)} placeholder="Tell me what needs me today." className={`${field} py-2`} />
      </Field>
      <Field label="How often">
        <select value={repeat} onChange={(event) => setRepeat(event.target.value as Repeat)} className={`${field} min-h-11`}>
          {REPEATS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </Field>
      {repeat === 'every' ? (
        <Field label="Hours between runs">
          <input type="number" min={1} max={24} value={hours} onChange={(event) => setHours(Number(event.target.value))} className={`${field} min-h-11`} />
        </Field>
      ) : repeat === 'once' ? (
        <Field label="Date and time">
          <input type="datetime-local" value={onceAt} required onChange={(event) => setOnceAt(event.target.value)} className={`${field} min-h-11`} />
        </Field>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Time">
            <input type="time" value={time} required onChange={(event) => setTime(event.target.value)} className={`${field} min-h-11`} />
          </Field>
          {repeat === 'weekly' && (
            <Field label="Day">
              <select value={day} onChange={(event) => setDay(Number(event.target.value))} className={`${field} min-h-11`}>
                {DAYS.map((name, index) => <option key={name} value={index}>{name}</option>)}
              </select>
            </Field>
          )}
        </div>
      )}
      <Switch label="Only remind me" hint="Say it to me at the time. Tic does not run." checked={reminder} onChange={setReminder} />
      {channels.length > 1 && (
        <Field label="Send results to">
          <select value={channel} onChange={(event) => setChannel(event.target.value as RoutineChannel)} className={`${field} min-h-11`}>
            {channels.map((option) => <option key={option} value={option}>{CHANNEL_WORDS[option]}</option>)}
          </select>
        </Field>
      )}
      <p className="text-[15px] leading-6 text-ink-200" aria-live="polite">{sentence ? `Runs: ${sentence}.` : ''}</p>
      {problem && <p role="alert" className="text-[13px] text-danger">{problem}</p>}
      <div className="flex justify-end gap-2">
        <Button className="min-h-11" onClick={onCancel} disabled={busy}>Cancel</Button>
        <Button type="submit" tone="go" filled icon={Plus} className="min-h-11" busy={busy}>Save routine</Button>
      </div>
    </form>
  );
}

/**
 * The research digest: off until turned on. It searches only the topics typed here, reads only what it finds, and writes a
 * digest with sources. It cannot change, send, share or buy anything.
 */
function ResearchSection({ tic, research, live, act }: { tic: TicProfile; research: TicSettings['research']; live: boolean; act: Act }) {
  const [topicsText, setTopicsText] = useState((research?.topics ?? []).join('\n'));
  const [at, setAt] = useState(research?.at ?? '07:00');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const topics = topicsText.split('\n').map((line) => line.trim()).filter(Boolean);
  const checked = topics.length > 0 && topics.length <= RESEARCH_TOPICS_MAX && isClock(at);

  const save = async (value: TicSettings['research']) => {
    setBusy(true);
    const reply = await act({ do: 'settings', tic: tic.id, change: { research: value } });
    setBusy(false);
    setProblem(reply.ok ? null : reply.error);
  };

  const toggle = (on: boolean) => {
    if (!on) { void save(null); return; }
    if (!checked) { setProblem(topics.length > RESEARCH_TOPICS_MAX ? `Keep to ${RESEARCH_TOPICS_MAX} topics.` : topics.length ? 'Give the time as HH:MM.' : 'Type at least one topic.'); return; }
    void save({ topics, at });
  };

  return (
    <section aria-labelledby="research-digest" className="space-y-3 rounded-2xl border border-ink-700 p-3.5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <Heading id="research-digest">Research digest</Heading>
          <p className="text-sm leading-5 text-ink-300">Searches the web for the topics you type and writes a short digest with sources. It only reads: it cannot change, send, share or buy anything. Your mail, calendar and memory are never searched.</p>
        </div>
        <div className="shrink-0">
          <Switch label="On" checked={research !== null} disabled={!live || busy} onChange={toggle} />
        </div>
      </div>
      <Field label={`Topics, one per line (up to ${RESEARCH_TOPICS_MAX})`}>
        <textarea value={topicsText} rows={3} maxLength={1600} disabled={!live || busy} onChange={(event) => setTopicsText(event.target.value)} placeholder={'Local council planning\nAustralian rental rules'} className={`${field} py-2`} />
      </Field>
      <Field label="Time each day">
        <input type="time" value={at} disabled={!live || busy} onChange={(event) => setAt(event.target.value)} className={`${field} min-h-11`} />
      </Field>
      {research && <p className="text-[13px] leading-5 text-ink-400">{`Runs every day at ${research.at}: ${research.topics.join('; ')}.`}</p>}
      {problem && <p role="alert" className="text-[13px] text-danger">{problem}</p>}
      {research && (
        <div className="flex justify-end">
          <Button tone="good" filled className="min-h-11" busy={busy} disabled={!live || !checked} onClick={() => void save({ topics, at })}>Save changes</Button>
        </div>
      )}
    </section>
  );
}

/** The reasons given for thumbs-down on morning briefs. Each one is passed to the next brief until it is cleared here. */
function BriefPreferences({ tic, preferences, live, act }: { tic: TicProfile; preferences: BriefPreference[]; live: boolean; act: Act }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const clear = async (id?: string) => {
    setBusy(true);
    const reply = await act({ do: 'brief.preferences.clear', tic: tic.id, ...(id ? { id } : {}) });
    setBusy(false);
    setProblem(reply.ok ? null : reply.error);
  };
  return (
    <section aria-labelledby="brief-preferences" className="space-y-3">
      <Heading id="brief-preferences">Morning brief preferences</Heading>
      {preferences.length === 0 ? (
        <EmptyNote>No reasons yet. Mark a morning brief with a thumbs-down and say what was wrong. The next brief takes it into account.</EmptyNote>
      ) : (
        <>
          <p className="text-[13px] leading-5 text-ink-400">These are your words from thumbs-down reasons. The next brief takes them into account, where they fit. Clear one to stop it.</p>
          <ul aria-label="Morning brief preferences" className="space-y-2">
            {preferences.map((item) => (
              <li key={item.id} className="flex items-start gap-2 rounded-2xl border border-ink-700 p-3">
                <MarkdownRenderer markdown={item.text} className="min-w-0 flex-1 text-ink-200" contentClassName="text-[15px] leading-6" asTyped />
                <IconButton icon={Trash2} label={`Clear this reason: ${item.text}`} tip="Clear" tone="stop" className="!h-11 !w-11" disabled={!live || busy} onClick={() => void clear(item.id)} />
              </li>
            ))}
          </ul>
          <div className="flex justify-end">
            <Button tone="stop" className="min-h-11" busy={busy} disabled={!live} onClick={() => void clear()}>Clear all</Button>
          </div>
        </>
      )}
      {problem && <p role="alert" className="text-[13px] text-danger">{problem}</p>}
    </section>
  );
}
