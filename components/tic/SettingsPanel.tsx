'use client';

import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Button, IconButton, Switch } from '@/components/ui';
import { Field, field } from '@/components/ui/Field';
import type { TicColour, TicProfile, TicSettings } from '@/lib/tic/types';
import { CHECK_EVERY, COLOURS, isClock, LOOK_CHOICES } from './labels';
import { Face, type FaceLook } from './Face';
import { ColourPick } from './ColourPick';
import { Heading, type Act } from './shared';

const WATCH_LIMIT = 20;
const TOKEN_MIN = 1_000;

type Alerts = NonNullable<TicSettings['notify']>;
/** Every kind buzzes the phone until the person turns one off. */
const alertsOf = (settings: TicSettings): Alerts => ({
  briefs: settings.notify?.briefs ?? true,
  checkins: settings.notify?.checkins ?? true,
  reminders: settings.notify?.reminders ?? true,
  approvals: settings.notify?.approvals ?? true,
});
const tokensOf = (settings: TicSettings): string => (settings.dailyTokens ? String(settings.dailyTokens) : '');

export interface SettingsPanelProps {
  tic: TicProfile;
  settings: TicSettings;
  live: boolean;
  act: Act;
  onNewTic: () => void;
}

/** The Tic's name, look and manner, and when it acts by itself. Saved together. */
export function SettingsPanel({ tic, settings, live, act, onNewTic }: SettingsPanelProps) {
  const [name, setName] = useState(tic.name);
  const [about, setAbout] = useState(tic.about);
  const [colour, setColour] = useState<TicColour>(tic.colour);
  const [look, setLook] = useState<FaceLook>(settings.look ?? 'orbit');
  const [briefOn, setBriefOn] = useState(settings.briefAt !== null);
  const [brief, setBrief] = useState(settings.briefAt ?? '08:00');
  const [checkOn, setCheckOn] = useState(settings.checkin !== null);
  const [every, setEvery] = useState(settings.checkin?.everyMinutes ?? 60);
  const [checkFrom, setCheckFrom] = useState(settings.checkin?.from ?? '08:00');
  const [checkTo, setCheckTo] = useState(settings.checkin?.to ?? '18:00');
  const [quietOn, setQuietOn] = useState(settings.quiet !== null);
  const [quietFrom, setQuietFrom] = useState(settings.quiet?.from ?? '21:00');
  const [quietTo, setQuietTo] = useState(settings.quiet?.to ?? '07:00');
  const [watches, setWatches] = useState(settings.watches);
  const [watch, setWatch] = useState('');
  const [alerts, setAlerts] = useState<Alerts>(() => alertsOf(settings));
  const [learn, setLearn] = useState(settings.learn !== false);
  const [tokens, setTokens] = useState(() => tokensOf(settings));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // What was last saved, as one key. "Saved." shows only while the form still matches it, so any edit clears it.
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const formKey = JSON.stringify([name, about, colour, look, briefOn, brief, checkOn, every, checkFrom, checkTo, quietOn, quietFrom, quietTo, watches, watch, alerts, learn, tokens]);

  // Another Tic was picked: its words replace what was typed for the last one.
  useEffect(() => {
    setName(tic.name); setAbout(tic.about); setColour(tic.colour); setLook(settings.look ?? 'orbit');
    setBriefOn(settings.briefAt !== null); setBrief(settings.briefAt ?? '08:00');
    setCheckOn(settings.checkin !== null); setEvery(settings.checkin?.everyMinutes ?? 60);
    setCheckFrom(settings.checkin?.from ?? '08:00'); setCheckTo(settings.checkin?.to ?? '18:00');
    setQuietOn(settings.quiet !== null); setQuietFrom(settings.quiet?.from ?? '21:00'); setQuietTo(settings.quiet?.to ?? '07:00');
    setWatches(settings.watches);
    setAlerts(alertsOf(settings)); setTokens(tokensOf(settings)); setLearn(settings.learn !== false);
    // Only when the Tic changes: the poll brings fresh copies of the same settings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tic.id]);

  const addWatch = () => {
    const words = watch.trim();
    if (!words || watches.length >= WATCH_LIMIT) return;
    setWatches([...watches, words.slice(0, 300)]);
    setWatch('');
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return setProblem('Give Tic a name.');
    if (briefOn && !isClock(brief)) return setProblem('Give the morning brief time as HH:MM.');
    if (checkOn && !(isClock(checkFrom) && isClock(checkTo))) return setProblem('Give the check-in hours as HH:MM.');
    if (quietOn && !(isClock(quietFrom) && isClock(quietTo))) return setProblem('Give the quiet hours as HH:MM.');
    const limit = tokens.trim();
    if (limit && (!/^\d+$/.test(limit) || Number(limit) < TOKEN_MIN)) return setProblem('Give a daily token limit of at least 1,000, or leave it blank.');
    setBusy(true);
    setProblem(null);
    setSavedKey(null);
    const who = await act({ do: 'saveTic', tic: tic.id, name: name.trim(), colour, about: about.trim() });
    if (!who.ok) { setBusy(false); setProblem(who.error); return; }
    const change = await act({
      do: 'settings',
      tic: tic.id,
      change: {
        briefAt: briefOn ? brief : null,
        checkin: checkOn ? { everyMinutes: every, from: checkFrom, to: checkTo } : null,
        quiet: quietOn ? { from: quietFrom, to: quietTo } : null,
        watches,
        notify: alerts,
        learn,
        look,
        ...(limit ? { dailyTokens: Number(limit) } : settings.dailyTokens ? { dailyTokens: null } : {}),
      },
    });
    setBusy(false);
    if (change.ok) setSavedKey(formKey);
    // The name, colour and "how Tic behaves" text went through first, so say that part is kept.
    else setProblem(`Name, colour and how Tic behaves were saved. The other settings were not: ${change.error}`);
  };

  const disabled = !live || busy;
  return (
    <form noValidate onSubmit={(event) => void save(event)} className="space-y-6" aria-label="Tic settings">
      <section className="space-y-3" aria-labelledby="look-heading">
        <Heading id="look-heading">Name and look</Heading>
        <Field label="Name">
          <input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <ColourPick value={colour} onChange={setColour} />
        <div role="group" aria-labelledby="face-heading" className="space-y-2">
          <p id="face-heading" className="text-[15px] font-medium text-ink-100">Tic&apos;s face</p>
          <div className="grid grid-cols-3 gap-2">
            {LOOK_CHOICES.map((choice) => (
              <button key={choice.id} type="button" aria-pressed={look === choice.id} disabled={disabled} title={choice.hint} onClick={() => setLook(choice.id)} className={`ui-target flex min-h-11 flex-col items-center gap-1 rounded-2xl border px-2 py-3 text-[13px] leading-5 text-ink-100 disabled:opacity-50 ${look === choice.id ? 'border-accent bg-accent/15' : 'border-ink-600'}`}>
                <Face state="idle" colour={COLOURS[colour].hex} look={choice.id} size={40} decorative />
                <span>{choice.label}</span>
              </button>
            ))}
          </div>
        </div>
        <Field label="How should Tic behave?">
          <textarea value={about} maxLength={4000} rows={3} onChange={(event) => setAbout(event.target.value)} placeholder="Short and direct. Ask before anything with money." className={`${field} py-2`} />
        </Field>
      </section>

      <section className="space-y-3" aria-labelledby="brief-heading">
        <Heading id="brief-heading">Morning brief</Heading>
        <Switch label="Send a morning brief" hint="A short list of what needs you today." checked={briefOn} disabled={disabled} onChange={setBriefOn} />
        {briefOn && (
          <Field label="Brief time">
            <input type="time" value={brief} onChange={(event) => setBrief(event.target.value)} className={`${field} min-h-11`} />
          </Field>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="check-heading">
        <Heading id="check-heading">Check-ins</Heading>
        <Switch label="Check on things by itself" hint="Tic looks at what you watch and tells you only what matters." checked={checkOn} disabled={disabled} onChange={setCheckOn} />
        {checkOn && (
          <>
            <Field label="How often">
              <select value={every} onChange={(event) => setEvery(Number(event.target.value))} className={`${field} min-h-11`}>
                {CHECK_EVERY.map((item) => <option key={item.minutes} value={item.minutes}>{item.label}</option>)}
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="From"><input type="time" value={checkFrom} onChange={(event) => setCheckFrom(event.target.value)} className={`${field} min-h-11`} /></Field>
              <Field label="Until"><input type="time" value={checkTo} onChange={(event) => setCheckTo(event.target.value)} className={`${field} min-h-11`} /></Field>
            </div>
          </>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="learn-heading">
        <Heading id="learn-heading">Learning</Heading>
        <Switch label="Learn from our chats" hint="Tic keeps lasting things you say about yourself. See and forget them under Memory." checked={learn} disabled={disabled} onChange={setLearn} />
      </section>

      <section className="space-y-3" aria-labelledby="quiet-heading">
        <Heading id="quiet-heading">Quiet hours</Heading>
        <Switch label="Keep quiet at night" hint="No notifications in these hours. Results wait until morning." checked={quietOn} disabled={disabled} onChange={setQuietOn} />
        {quietOn && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="From"><input type="time" value={quietFrom} onChange={(event) => setQuietFrom(event.target.value)} className={`${field} min-h-11`} /></Field>
            <Field label="Until"><input type="time" value={quietTo} onChange={(event) => setQuietTo(event.target.value)} className={`${field} min-h-11`} /></Field>
          </div>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="alerts-heading">
        <Heading id="alerts-heading">Phone alerts</Heading>
        <p className="text-[13px] leading-5 text-ink-400">Which of Tic&apos;s messages may buzz your phone. Everything still shows in the app.</p>
        <Switch label="Morning brief" hint="The day's list." checked={alerts.briefs} disabled={disabled} onChange={(on) => setAlerts((now) => ({ ...now, briefs: on }))} />
        <Switch label="Check-ins" hint="When Tic has found something that matters." checked={alerts.checkins} disabled={disabled} onChange={(on) => setAlerts((now) => ({ ...now, checkins: on }))} />
        <Switch label="Reminders" hint="When a reminder is due." checked={alerts.reminders} disabled={disabled} onChange={(on) => setAlerts((now) => ({ ...now, reminders: on }))} />
        <Switch label="Approvals" hint="When Tic is waiting for your yes." checked={alerts.approvals} disabled={disabled} onChange={(on) => setAlerts((now) => ({ ...now, approvals: on }))} />
      </section>

      <section className="space-y-3" aria-labelledby="tokens-heading">
        <Heading id="tokens-heading">Daily token limit</Heading>
        <Field label="Most tokens Tic may use in a day">
          <input type="number" inputMode="numeric" min={TOKEN_MIN} step={1000} value={tokens} placeholder="No limit" disabled={disabled} onChange={(event) => setTokens(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <p className="text-[13px] leading-5 text-ink-400">Leave it blank for no limit.</p>
      </section>

      <section className="space-y-3" aria-labelledby="watch-heading">
        <Heading id="watch-heading">What to watch</Heading>
        <p className="text-[13px] leading-5 text-ink-400">Used at check-ins. Say it as you would to a person.</p>
        {watches.length > 0 && (
          <ul className="divide-y divide-ink-700 rounded-2xl border border-ink-700">
            {watches.map((item, index) => (
              <li key={`${item}-${index}`} className="flex items-center gap-2 py-1 pl-4 pr-1">
                <span className="min-w-0 flex-1 break-words py-2 text-[15px] leading-6 text-ink-100">{item}</span>
                <IconButton icon={Trash2} label={`Stop watching: ${item}`} tip="Remove" tone="stop" className="!h-11 !w-11 shrink-0" disabled={busy} onClick={() => setWatches(watches.filter((_, at) => at !== index))} />
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-end gap-2">
          <Field label="Add something to watch" className="flex-1">
            <input value={watch} maxLength={300} onChange={(event) => setWatch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addWatch(); } }} placeholder="The Sydney flights for March" className={`${field} min-h-11`} />
          </Field>
          <IconButton icon={Plus} tone="go" label="Add this watch" tip="Add" disabled={!watch.trim() || watches.length >= WATCH_LIMIT || busy} onClick={addWatch} />
        </div>
      </section>

      {problem && <p role="alert" className="text-[13px] text-danger">{problem}</p>}
      <div className="sticky bottom-0 -mx-5 flex flex-wrap items-center justify-between gap-2 border-t border-ink-700 bg-ink-950 px-5 py-3">
        <p role="status" className="text-[13px] text-ink-300">{savedKey !== null && savedKey === formKey ? 'Saved.' : ''}</p>
        <div className="flex gap-2">
          <IconButton icon={Plus} label="Add another Tic" tip="Add another Tic" tone="go" className="!h-11 !w-11" disabled={busy} onClick={onNewTic} />
          <Button type="submit" tone="go" filled className="min-h-11" busy={busy} disabled={!live}>Save changes</Button>
        </div>
      </div>
    </form>
  );
}
