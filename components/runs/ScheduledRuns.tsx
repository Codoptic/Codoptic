'use client';

import { useId, useCallback, useEffect, useState, type FormEvent } from 'react';
import type { ScheduleView } from '@/lib/code-space/runtime/schedules/store';
import { describeTiming, type Timing } from '@/lib/code-space/runtime/schedules/timing';
import { useDiagramStore } from '@/lib/state/store';
import { CalendarClock, CalendarPlus, CircleAlert, Pause, Pencil, Play, RotateCw, Trash2 } from 'lucide-react';
import { Button, Dialog, Field, IconButton, field } from '@/components/ui';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { createSchedule, deleteSchedule, readSchedules, runScheduleNow, updateSchedule, type ScheduleBody } from './schedulesApi';
import type { ProjectChoice } from './runsApi';
import { LoadingRows, StatePanel, TabToolbar } from './StatePanel';
import { scheduleNeedsLook } from './runsView';

const RELOAD_MS = 30_000;

const AUTONOMY: Array<{ value: string; label: string }> = [
  { value: 'suggest_only', label: 'Suggest only: no changes, no commands' },
  { value: 'approval_required', label: 'Ask before every change' },
  { value: 'auto_safe_tools', label: 'Automatic for safe tools, asks for the rest' },
  { value: 'sandbox_autonomy', label: 'Automatic inside the sandbox' },
  { value: 'full_access_local', label: 'Full access: no questions' },
  { value: 'organization_policy', label: 'Follow the organisation policy' },
];

const MODES: Array<{ value: 'ask' | 'plan' | 'code'; label: string }> = [
  { value: 'code', label: 'Code: may change files' },
  { value: 'plan', label: 'Plan: writes a plan only' },
  { value: 'ask', label: 'Ask: answers questions' },
];

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const RESULT_WORDS: Record<NonNullable<ScheduleView['lastResult']>, string> = {
  running: 'Running now',
  finished: 'Last run finished',
  stopped: 'Last run was stopped',
  failed: 'Last run failed',
  skipped: 'Skipped',
  missed: 'Missed',
  unchanged: 'Not run',
};

interface Draft {
  name: string;
  projectId: string;
  prompt: string;
  autonomy: string;
  mode: 'ask' | 'plan' | 'code';
  model: string;
  when: Timing['kind'];
  at: string;
  every: string;
  unit: 'minutes' | 'hours';
  time: string;
  day: string;
  onlyWhenChanged: boolean;
  catchUp: boolean;
  keepGoing: boolean;
  condition: string;
}

function draftFrom(schedule: ScheduleView | null, projects: ProjectChoice[]): Draft {
  const base: Draft = {
    name: '', projectId: projects[0]?.id ?? '', prompt: '', autonomy: 'auto_safe_tools', mode: 'code', model: '', when: 'daily',
    at: '', every: '1', unit: 'hours', time: '09:00', day: '1', onlyWhenChanged: false, catchUp: false, keepGoing: false, condition: '',
  };
  if (!schedule) return base;
  const t = schedule.timing;
  const minutes = t.kind === 'every' ? t.minutes : 0;
  const hours = minutes % 60 === 0 && minutes >= 60;
  return {
    ...base,
    name: schedule.name,
    projectId: projects.find((p) => p.rootPath === schedule.projectRoot)?.id ?? '',
    prompt: schedule.prompt,
    autonomy: schedule.autonomy,
    mode: schedule.mode,
    model: schedule.model,
    when: t.kind,
    at: t.kind === 'once' ? t.at : '',
    every: t.kind === 'every' ? String(hours ? minutes / 60 : minutes) : base.every,
    unit: hours ? 'hours' : 'minutes',
    time: 'time' in t ? t.time : base.time,
    day: t.kind === 'weekly' ? String(t.day) : base.day,
    onlyWhenChanged: schedule.onlyWhenChanged,
    catchUp: schedule.catchUp,
    keepGoing: Boolean(schedule.goal),
    condition: schedule.goal?.condition ?? '',
  };
}

function timingFrom(draft: Draft): Timing | string {
  switch (draft.when) {
    case 'once':
      return draft.at ? { kind: 'once', at: draft.at } : 'Pick the date and time for the run.';
    case 'every': {
      const count = Number(draft.every);
      const minutes = Math.round(count * (draft.unit === 'hours' ? 60 : 1));
      return Number.isFinite(count) && minutes >= 5 ? { kind: 'every', minutes } : 'Repeat every 5 minutes or more.';
    }
    case 'weekly':
      return { kind: 'weekly', day: Number(draft.day), time: draft.time };
    default:
      return { kind: draft.when, time: draft.time } as Timing;
  }
}

function when(ms: number | null): string {
  return ms === null ? '' : new Date(ms).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function ScheduledRuns({ projects, onAttention }: { projects: ProjectChoice[]; onAttention?: (count: number) => void }) {
  const [schedules, setSchedules] = useState<ScheduleView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ScheduleView | 'new' | null>(null);
  const [deleting, setDeleting] = useState<ScheduleView | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const providerId = useDiagramStore((s) => s.provider.provider);

  const reload = useCallback(async () => {
    const read = await readSchedules();
    if (read.ok) {
      setSchedules(read.value);
      setLoadError(null);
    } else setLoadError(read.error);
  }, []);

  useEffect(() => {
    void reload();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void reload();
    }, RELOAD_MS);
    return () => window.clearInterval(timer);
  }, [reload]);

  useEffect(() => {
    onAttention?.(schedules?.filter(scheduleNeedsLook).length ?? 0);
  }, [schedules, onAttention]);

  const act = async (action: () => Promise<{ ok: boolean; error?: string }>, failed: string) => {
    setMessage(null);
    const done = await action();
    if (!done.ok) setMessage(`${failed} ${done.error ?? ''}`.trim());
    await reload();
  };

  const remove = (schedule: ScheduleView) => {
    setDeleting(null);
    void act(() => deleteSchedule(schedule.id), 'The schedule was not deleted.');
  };

  return (
    <section aria-label="Scheduled runs" className="space-y-3">
      <TabToolbar
        text="Scheduled runs start on their own only while Codoptic is running on this Mac. If the Mac is asleep or Codoptic is closed, they do not run. A run that was missed shows as missed, unless you ticked catch up."
        action={
          <Button tone="go" filled icon={CalendarPlus} disabled={projects.length === 0} onClick={() => setEditing('new')}>
            New schedule
          </Button>
        }
      />

      {projects.length === 0 && <p className="text-[13px] text-ink-400">Open a project in Code Space first, then you can schedule runs for it.</p>}
      {(loadError || message) && (
        <StatePanel Icon={CircleAlert} tone="danger" title={message ? 'That did not work' : 'The schedules could not be read'} action={<IconButton icon={RotateCw} tone="warn" label="Try again" tip="Try again" onClick={() => { setMessage(null); void reload(); }} />}>
          {message ?? loadError}
        </StatePanel>
      )}

      {editing !== null && (
        <Dialog
          title={editing === 'new' ? 'New schedule' : 'Edit schedule'}
          width={640}
          onClose={() => setEditing(null)}
        >
          <ScheduleForm
            key={editing === 'new' ? 'new' : editing.id}
            schedule={editing === 'new' ? null : editing}
            projects={projects}
            providerId={editing === 'new' ? providerId : editing.providerId}
            onDone={() => {
              setEditing(null);
              void reload();
            }}
            onCancel={() => setEditing(null)}
          />
        </Dialog>
      )}

      {schedules === null ? (
        loadError ? null : <LoadingRows label="Loading schedules" rows={2} />
      ) : schedules.length === 0 ? (
        <StatePanel Icon={CalendarClock} title="No schedules yet.">Create one, and Codoptic runs it at the time you set.</StatePanel>
      ) : (
        <ul>
          {schedules.map((schedule) => (
            <li key={schedule.id} className="border-t border-ink-700 py-3">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink-100">{schedule.name}</p>
                  <p className="text-[13px] text-ink-400">
                    {schedule.projectName} · {describeTiming(schedule.timing)} · {schedule.mode} mode · {AUTONOMY.find((a) => a.value === schedule.autonomy)?.label ?? schedule.autonomy}
                  </p>
                  <p className="mt-0.5 text-[13px] text-ink-300">
                    {!schedule.enabled
                      ? schedule.nextRunAt === null && schedule.timing.kind === 'once' ? 'Done' : 'Paused'
                      : schedule.nextRunAt !== null ? `Next run: ${when(schedule.nextRunAt)}` : 'No next run'}
                    {schedule.lastResult && (
                      <span className={schedule.lastResult === 'failed' ? 'text-danger' : schedule.lastResult === 'missed' ? 'text-warn' : ''}> · {RESULT_WORDS[schedule.lastResult]}</span>
                    )}
                  </p>
                  {schedule.lastMessage && <p className="text-[13px] text-ink-400">{schedule.lastMessage}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <IconButton icon={Play} label="Run now" tip="Run this schedule now" tone="go" disabled={schedule.running} busy={schedule.running} onClick={() => void act(() => runScheduleNow(schedule.id), 'The run did not start.')} />
                  {schedule.enabled ? (
                    <IconButton icon={Pause} label="Pause" tip="Pause this schedule" tone="warn" onClick={() => void act(() => updateSchedule(schedule.id, { enabled: false }), 'The schedule did not change.')} />
                  ) : (
                    <IconButton icon={Play} label="Resume" tip="Resume this schedule" tone="good" onClick={() => void act(() => updateSchedule(schedule.id, { enabled: true }), 'The schedule did not change.')} />
                  )}
                  <IconButton icon={Pencil} label={`Edit ${schedule.name}`} tip="Edit this schedule" tone="change" onClick={() => setEditing(schedule)} />
                  <IconButton icon={Trash2} label={`Delete ${schedule.name}`} tip="Delete this schedule" tone="stop" onClick={() => setDeleting(schedule)} />
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={deleting !== null}
        title="Delete this schedule?"
        confirmLabel="Delete schedule"
        message={deleting ? `“${deleting.name}” will stop and its run history is removed. Files that earlier runs changed stay as they are. This cannot be undone.` : ''}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && remove(deleting)}
      />
    </section>
  );
}

function ScheduleForm({ schedule, projects, providerId, onDone, onCancel }: { schedule: ScheduleView | null; projects: ProjectChoice[]; providerId: string; onDone: () => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<Draft>(() => draftFrom(schedule, projects));
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<'name' | 'prompt' | null>(null);
  const errorId = useId();
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const project = projects.find((p) => p.id === draft.projectId) ?? projects[0];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const empty = !draft.name.trim() ? 'name' : !draft.prompt.trim() ? 'prompt' : null;
    setMissing(empty);
    if (empty) {
      (event.currentTarget as HTMLFormElement).querySelector<HTMLElement>(`[name="${empty}"]`)?.focus();
      return setError(empty === 'name' ? 'Give the schedule a name.' : 'Say what the run should do.');
    }
    if (!project) return setError('Pick a project.');
    const timing = timingFrom(draft);
    if (typeof timing === 'string') return setError(timing);
    const body: ScheduleBody = {
      name: draft.name,
      prompt: draft.prompt,
      mode: draft.mode,
      autonomy: draft.autonomy,
      model: draft.model.trim(),
      timing,
      onlyWhenChanged: draft.onlyWhenChanged,
      catchUp: draft.catchUp,
      goal: draft.keepGoing && draft.condition.trim() ? { condition: draft.condition.trim() } : null,
    };
    setBusy(true);
    const done = schedule
      ? await updateSchedule(schedule.id, body)
      : await createSchedule({ ...body, projectRoot: project.rootPath, projectName: project.name, providerId, goal: body.goal ?? undefined });
    setBusy(false);
    if (done.ok) onDone();
    else setError(done.error);
  };

  return (
    <form onSubmit={submit} aria-label={schedule ? 'Edit schedule' : 'New schedule'} className="space-y-4">
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Name">
          <input name="name" className={field} aria-invalid={missing === 'name'} aria-describedby={missing === 'name' ? errorId : undefined} value={draft.name} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="Project">
          <select className={field} value={project?.id ?? ''} disabled={schedule !== null} onChange={(e) => set('projectId', e.target.value)}>
            {projects.map((item) => (
              <option key={item.id} value={item.id}>{item.name}</option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="What the run should do">
        <textarea name="prompt" className={`${field} min-h-24 py-2`} aria-invalid={missing === 'prompt'} aria-describedby={missing === 'prompt' ? errorId : undefined} value={draft.prompt} onChange={(e) => set('prompt', e.target.value)} />
      </Field>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Mode">
          <select className={field} value={draft.mode} onChange={(e) => set('mode', e.target.value as Draft['mode'])}>
            {MODES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </Field>
        <Field label="What it may do">
          <select className={field} value={draft.autonomy} onChange={(e) => set('autonomy', e.target.value)}>
            {AUTONOMY.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </Field>
      </div>
      {draft.autonomy === 'full_access_local' && (
        <p role="note" className="rounded-md border border-warn/50 px-3 py-2 text-[13px] text-ink-200">
          Full access: nobody will be watching this run. It may change files and run commands without asking.
        </p>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1.5">
          <Field label={`Model (${providerId})`}>
            <input className={field} value={draft.model} placeholder="Leave empty for the provider's default" onChange={(e) => set('model', e.target.value)} />
          </Field>
          <p className="text-[13px] text-ink-400">The key comes from .env.local, never from this form.</p>
        </div>
        <Field label="When">
          <select className={field} value={draft.when} onChange={(e) => set('when', e.target.value as Timing['kind'])}>
            <option value="once">Once, at a set time</option>
            <option value="every">Every so many minutes or hours</option>
            <option value="daily">Every day at a time</option>
            <option value="weekdays">Weekdays at a time</option>
            <option value="weekly">Every week on a day</option>
          </select>
        </Field>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {draft.when === 'once' && (
          <Field label="Date and time">
            <input type="datetime-local" className={field} value={draft.at} onChange={(e) => set('at', e.target.value)} />
          </Field>
        )}
        {draft.when === 'every' && (
          <>
            <Field label="Repeat every">
              <input type="number" min={1} className={field} value={draft.every} onChange={(e) => set('every', e.target.value)} />
            </Field>
            <Field label="Unit">
              <select className={field} value={draft.unit} onChange={(e) => set('unit', e.target.value as Draft['unit'])}>
                <option value="minutes">minutes</option>
                <option value="hours">hours</option>
              </select>
            </Field>
          </>
        )}
        {draft.when === 'weekly' && (
          <Field label="Day">
            <select className={field} value={draft.day} onChange={(e) => set('day', e.target.value)}>
              {DAYS.map((name, index) => <option key={name} value={index}>{name}</option>)}
            </select>
          </Field>
        )}
        {(draft.when === 'daily' || draft.when === 'weekdays' || draft.when === 'weekly') && (
          <Field label="Time">
            <input type="time" className={field} value={draft.time} onChange={(e) => set('time', e.target.value)} />
          </Field>
        )}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-[13px] text-ink-300">
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.onlyWhenChanged} onChange={(e) => set('onlyWhenChanged', e.target.checked)} /> Only run when files changed since the last run</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.catchUp} onChange={(e) => set('catchUp', e.target.checked)} /> Catch up if missed, within 24 hours</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.keepGoing} onChange={(e) => set('keepGoing', e.target.checked)} /> Keep working until a condition is met</label>
      </div>
      {draft.keepGoing && (
        <Field label="The condition that means it is finished">
          <textarea className={`${field} min-h-16 py-2`} value={draft.condition} onChange={(e) => set('condition', e.target.value)} />
        </Field>
      )}
      {error && <p id={errorId} role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="sticky -bottom-4 -mx-5 -mb-4 flex flex-wrap justify-end gap-2 border-t border-ink-800 bg-ink-900 px-5 py-3">
        <Button tone="go" filled type="submit" disabled={busy}>{busy ? 'Saving…' : schedule ? 'Save changes' : 'Save schedule'}</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
