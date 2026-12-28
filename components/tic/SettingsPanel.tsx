'use client';

import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Button, IconButton, Switch } from '@/components/ui';
import { Field, field } from '@/components/ui/Field';
import type { TicColour, TicProfile, TicSettings } from '@/lib/tic/types';
import { CHECK_EVERY, isClock } from './labels';
import { ColourPick } from './ColourPick';
import { Heading, type Act } from './shared';

const WATCH_LIMIT = 20;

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
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // Another Tic was picked: its words replace what was typed for the last one.
  useEffect(() => {
    setName(tic.name); setAbout(tic.about); setColour(tic.colour);
    setBriefOn(settings.briefAt !== null); setBrief(settings.briefAt ?? '08:00');
    setCheckOn(settings.checkin !== null); setEvery(settings.checkin?.everyMinutes ?? 60);
    setCheckFrom(settings.checkin?.from ?? '08:00'); setCheckTo(settings.checkin?.to ?? '18:00');
    setQuietOn(settings.quiet !== null); setQuietFrom(settings.quiet?.from ?? '21:00'); setQuietTo(settings.quiet?.to ?? '07:00');
    setWatches(settings.watches);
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
    setBusy(true);
    setProblem(null);
    setSaved(false);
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
      },
    });
    setBusy(false);
    if (change.ok) setSaved(true);
    else setProblem(change.error);
  };

  const disabled = !live || busy;
  return (
    <form onSubmit={(event) => void save(event)} className="space-y-6" aria-label="Tic settings">
      <section className="space-y-3" aria-labelledby="look-heading">
        <Heading id="look-heading">Name and look</Heading>
        <Field label="Name">
          <input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <ColourPick value={colour} onChange={setColour} />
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
          <Button icon={Plus} className="min-h-11" disabled={!watch.trim() || watches.length >= WATCH_LIMIT || busy} onClick={addWatch}>Add</Button>
        </div>
      </section>

      {problem && <p role="alert" className="text-[13px] text-danger">{problem}</p>}
      <div className="sticky bottom-0 -mx-5 flex flex-wrap items-center justify-between gap-2 border-t border-ink-700 bg-ink-950 px-5 py-3">
        <p role="status" className="text-[13px] text-ink-300">{saved ? 'Saved.' : ''}</p>
        <div className="flex gap-2">
          <Button className="min-h-11" onClick={onNewTic} disabled={busy}>Add another Tic</Button>
          <Button type="submit" tone="go" filled className="min-h-11" busy={busy} disabled={!live}>Save changes</Button>
        </div>
      </div>
    </form>
  );
}
