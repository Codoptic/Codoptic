'use client';

import { useState } from 'react';
import { CalendarClock, ChevronRight, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { Button, Dialog, Field, field, IconButton, Switch } from '@/components/ui';
import { nextOccurrence, type Timing } from '@/lib/code-space/runtime/schedules/timing';
import type { ActResult, PhoneProject, PhoneSchedule } from '@/lib/remote/types';
import { changePage, PageState, Said, useReadPage } from './settingsApi';
import type { PageProps } from './SettingsScreen';

interface Detail { id: string; prompt: string; mode: 'ask' | 'plan' | 'code'; timing: Timing; onlyWhenChanged: boolean }
interface SchedulesView { schedules: PhoneSchedule[]; details: Detail[]; projects: PhoneProject[] }

const MODES = [{ id: 'ask', label: 'Ask: answer questions' }, { id: 'plan', label: 'Plan: write a plan first' }, { id: 'code', label: 'Code: change files' }] as const;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The next time in plain words, for the form to show before it is saved. */
export function nextInWords(timing: Timing, now = Date.now()): string {
  const next = nextOccurrence(timing, now, now);
  if (next === null) return 'That time has already passed. Pick a later time.';
  return `Next run: ${new Date(next).toLocaleString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' })}`;
}

/** The laptop's schedules: make, edit, remove, turn on or off, run now. Changes go through the same checks as the Mac. */
/** The one way to Schedules from the sessions list: a row that opens the Schedules page in Settings. */
export function ScheduleLink({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-ink-700 px-4 text-left active:bg-ink-850">
      <CalendarClock size={20} aria-hidden className="shrink-0 text-ink-400" />
      <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium text-ink-100">Schedules</span><span className="block truncate text-[13px] text-ink-400">Work that starts by itself</span></span>
      <ChevronRight size={20} aria-hidden className="shrink-0 text-ink-500" />
    </button>
  );
}

export function SchedulesPage({ live, onSaid }: PageProps) {
  const { loaded, reload, set } = useReadPage<SchedulesView>('schedules');
  const [form, setForm] = useState<{ mode: 'new' } | { mode: 'edit'; id: string } | null>(null);
  const [removing, setRemoving] = useState<PhoneSchedule | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  /** One change to one schedule. The switch shows the new state at once and goes back, with the reason, if it did not save. */
  const change = async (schedule: PhoneSchedule, body: Record<string, unknown>, patch: Partial<PhoneSchedule>) => {
    const before = schedule;
    set((view) => ({ ...view, schedules: view.schedules.map((item) => (item.id === schedule.id ? { ...item, ...patch } : item)) }));
    setBusy(schedule.id);
    setSaid(null);
    const result: ActResult = await changePage('schedules', body);
    setBusy(null);
    if (result.ok) {
      onSaid(result);
      reload();
    } else {
      set((view) => ({ ...view, schedules: view.schedules.map((item) => (item.id === before.id ? before : item)) }));
      setSaid(`Not changed. ${result.said}`);
    }
  };

  return (
    <PageState loaded={loaded} reload={reload}>
      {(view) => {
        const editing = form?.mode === 'edit' ? view.schedules.find((item) => item.id === form.id) : undefined;
        const detail = form?.mode === 'edit' ? view.details.find((item) => item.id === form.id) : undefined;
        return (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[13px] leading-5 text-ink-400">Runs start by themselves at their time. A run uses your Mac’s default model.</p>
              <IconButton icon={Plus} label="New schedule" tip="Make a new schedule" tone="go" filled className="!h-11 !w-11 shrink-0" disabled={!live || !view.projects.length} onClick={() => setForm({ mode: 'new' })} />
            </div>
            {!view.projects.length && <p className="text-base text-ink-300">Open a project on your Mac to schedule work in it.</p>}
            {!view.schedules.length && view.projects.length > 0 && <p className="text-base text-ink-300">No schedules yet.</p>}
            <ul className="divide-y divide-ink-700 rounded-2xl border border-ink-700">
              {view.schedules.map((schedule) => (
                <li key={schedule.id} className="space-y-2 px-4 py-3">
                  <Switch label={schedule.name} hint={`${schedule.project} · ${schedule.when}${schedule.on && schedule.nextRunAt ? ` · next ${formatWhen(schedule.nextRunAt)}` : ''}${schedule.running ? ' · running now' : ''}`} checked={schedule.on} disabled={!live || busy === schedule.id} onChange={(on) => void change(schedule, { do: 'on', id: schedule.id, on }, { on, nextRunAt: on ? schedule.nextRunAt : null })} />
                  {schedule.lastResult && <p className="text-[13px] text-ink-400">Last run: {schedule.lastResult}</p>}
                  <div className="flex flex-wrap gap-2">
                    <IconButton icon={Play} label={`Run ${schedule.name} now`} tip="Run this schedule now" tone="go" className="!h-11 !w-11" disabled={!live || busy === schedule.id || schedule.running} busy={schedule.running} onClick={() => void change(schedule, { do: 'run', id: schedule.id }, {})} />
                    <IconButton icon={Pencil} label={`Edit ${schedule.name}`} tip="Edit this schedule" tone="change" className="!h-11 !w-11" disabled={!live || !view.details.some((item) => item.id === schedule.id)} onClick={() => setForm({ mode: 'edit', id: schedule.id })} />
                    <IconButton icon={Trash2} label={`Delete ${schedule.name}`} tip="Delete this schedule" tone="stop" className="!h-11 !w-11" disabled={!live} onClick={() => setRemoving(schedule)} />
                  </div>
                </li>
              ))}
            </ul>
            <Said text={said} />
            {form && (form.mode === 'new' || (editing && detail)) && (
              <ScheduleForm
                projects={view.projects}
                start={detail ?? null}
                startName={editing?.name ?? ''}
                startProject={editing?.project ?? ''}
                editId={form.mode === 'edit' ? form.id : null}
                onClose={() => setForm(null)}
                onSaved={(result) => { setForm(null); onSaid(result); reload(); }}
              />
            )}
            {removing && <DeleteDialog schedule={removing} onClose={() => setRemoving(null)} onDone={(result) => { setRemoving(null); onSaid(result); reload(); }} />}
          </div>
        );
      }}
    </PageState>
  );
}

function formatWhen(at: number): string {
  return new Date(at).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

type Kind = Timing['kind'];

function ScheduleForm({ projects, start, startName, startProject, editId, onClose, onSaved }: { projects: PhoneProject[]; start: Detail | null; startName: string; startProject: string; editId: string | null; onClose: () => void; onSaved: (result: ActResult) => void }) {
  const [name, setName] = useState(startName);
  const [project, setProject] = useState(projects[0]?.id ?? '');
  const [prompt, setPrompt] = useState(start?.prompt ?? '');
  const [mode, setMode] = useState<Detail['mode']>(start?.mode ?? 'code');
  const [kind, setKind] = useState<Kind>(start?.timing.kind ?? 'daily');
  const [at, setAt] = useState(start?.timing.kind === 'once' ? start.timing.at : '');
  const [minutes, setMinutes] = useState(start?.timing.kind === 'every' ? String(start.timing.minutes) : '60');
  const [time, setTime] = useState(start && 'time' in start.timing ? start.timing.time : '09:00');
  const [day, setDay] = useState(start?.timing.kind === 'weekly' ? start.timing.day : 1);
  const [onlyWhenChanged, setOnlyWhenChanged] = useState(start?.onlyWhenChanged ?? false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  const timing: Timing | null = (() => {
    if (kind === 'once') return at ? { kind, at } : null;
    if (kind === 'every') return Number.isInteger(Number(minutes)) && Number(minutes) >= 5 ? { kind, minutes: Number(minutes) } : null;
    if (kind === 'weekly') return time ? { kind, day, time } : null;
    return time ? { kind, time } : null;
  })();
  const ready = name.trim() && prompt.trim() && timing && (editId || project);

  const save = async () => {
    if (!timing || !ready) return;
    setBusy(true);
    setSaid(null);
    const result = editId
      ? await changePage('schedules', { do: 'edit', id: editId, patch: { name: name.trim(), prompt: prompt.trim(), mode, timing, onlyWhenChanged } })
      : await changePage('schedules', { do: 'create', input: { name: name.trim(), project, prompt: prompt.trim(), mode, timing, onlyWhenChanged, enabled: true } });
    setBusy(false);
    if (result.ok) onSaved(result);
    else setSaid(result.said);
  };

  return (
    <Dialog
      title={editId ? 'Edit schedule' : 'New schedule'}
      description={timing ? nextInWords(timing) : 'Choose when it runs.'}
      onClose={onClose}
      actions={
        <div className="flex gap-2">
          <Button className="min-h-11 flex-1" onClick={onClose}>Cancel</Button>
          <Button className="min-h-11 flex-1" tone="go" filled busy={busy} disabled={!ready || busy} onClick={() => void save()}>Save</Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="Name"><input value={name} onChange={(event) => setName(event.target.value)} className={`${field} min-h-11`} /></Field>
        {!editId && (
          <Field label="Project">
            <select value={project} onChange={(event) => setProject(event.target.value)} className={`${field} min-h-11`}>
              {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </Field>
        )}
        {editId && <p className="text-[13px] text-ink-400">Project: {startProject}</p>}
        <Field label="What to do"><textarea rows={4} value={prompt} onChange={(event) => setPrompt(event.target.value)} className={`${field} py-2`} /></Field>
        <Field label="Mode">
          <select value={mode} onChange={(event) => setMode(event.target.value as Detail['mode'])} className={`${field} min-h-11`}>
            {MODES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </Field>
        <Field label="When">
          <select value={kind} onChange={(event) => setKind(event.target.value as Kind)} className={`${field} min-h-11`}>
            <option value="once">Once</option>
            <option value="every">Every few minutes</option>
            <option value="daily">Every day</option>
            <option value="weekdays">Weekdays</option>
            <option value="weekly">Once a week</option>
          </select>
        </Field>
        {kind === 'once' && <Field label="Date and time"><input type="datetime-local" value={at} onChange={(event) => setAt(event.target.value)} className={`${field} min-h-11`} /></Field>}
        {kind === 'every' && <Field label="Every (minutes, at least 5)"><input type="number" inputMode="numeric" min={5} max={10080} value={minutes} onChange={(event) => setMinutes(event.target.value)} className={`${field} min-h-11`} /></Field>}
        {kind === 'weekly' && <Field label="Day"><select value={day} onChange={(event) => setDay(Number(event.target.value))} className={`${field} min-h-11`}>{DAYS.map((label, index) => <option key={label} value={index}>{label}</option>)}</select></Field>}
        {(kind === 'daily' || kind === 'weekdays' || kind === 'weekly') && <Field label="Time"><input type="time" value={time} onChange={(event) => setTime(event.target.value)} className={`${field} min-h-11`} /></Field>}
        <Switch label="Only when files changed" hint="Skips a run when nothing in the project has changed since the last one." checked={onlyWhenChanged} onChange={setOnlyWhenChanged} />
        <Said text={said} />
      </div>
    </Dialog>
  );
}

function DeleteDialog({ schedule, onClose, onDone }: { schedule: PhoneSchedule; onClose: () => void; onDone: (result: ActResult) => void }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    const result = await changePage('schedules', { do: 'delete', id: schedule.id });
    setBusy(false);
    if (result.ok) onDone(result);
    else setSaid(result.said);
  };
  return (
    <Dialog title={`Delete ${schedule.name}?`} description="It will not run again. A run already going carries on." onClose={onClose} actions={<div className="flex gap-2"><Button className="min-h-11 flex-1" onClick={onClose}>Keep it</Button><Button className="min-h-11 flex-1" tone="stop" filled busy={busy} disabled={busy} onClick={() => void remove()}>Delete</Button></div>}>
      <Said text={said} />
    </Dialog>
  );
}
