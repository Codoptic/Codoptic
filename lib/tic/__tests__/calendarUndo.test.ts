import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appleTools, type JxaRunner } from '../connectors/apple';
import { withCalendarUndo } from '../undo/calendar';
import { CHANGE_UNDO_DAYS, openChange } from '../undo/changes';
import type { TicTool, ToolContext } from '../tool';

const TIC = 'tic_undo01';
const ctx: ToolContext = { ticId: TIC, via: 'phone' };
const dirs: string[] = [];
let events: Map<string, Record<string, unknown>>;
let counter: number;
let base: TicTool[];
let tools: TicTool[];
let clock: number;

/** A fake Calendar: keeps events in memory and answers the three scripts the connector uses. */
const fakeCalendar: JxaRunner = async (script, args) => {
  const input = JSON.parse(args[0] ?? '{}') as Record<string, string>;
  if (script.includes('cal.Event(props)')) {
    if (input.calendar === 'Gone') return JSON.stringify({ error: 'no-calendar' });
    counter += 1;
    const id = `EV${counter}`;
    events.set(id, { title: input.title ?? '', start: input.start ?? '', end: input.end ?? '', location: input.location ?? '', notes: input.notes ?? '', calendar: input.calendar || 'Work' });
    return JSON.stringify({ id, invitesAdded: true });
  }
  if (script.includes("Application('Calendar').delete(found[0])")) {
    const found = events.get(input.id ?? '');
    if (!found) return JSON.stringify({ deleted: false });
    events.delete(input.id ?? '');
    return JSON.stringify({ deleted: true, title: found.title });
  }
  const found = events.get(input.id ?? '');
  return JSON.stringify(found ? { id: input.id, ...found } : {});
};


const tool = (name: string) => tools.find((item) => item.spec.name === name)!;

beforeEach(async () => {
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-cal-undo-'));
  dirs.push(state);
  process.env.CODOPTIC_STATE_DIR = state;
  events = new Map();
  counter = 0;
  clock = Date.parse('2026-12-31T09:00:00Z');
  base = appleTools(true, fakeCalendar);
  tools = withCalendarUndo(TIC, base, { snapshot: async (id) => {
    const found = events.get(id);
    return found ? { id, title: String(found.title ?? ''), start: String(found.start ?? ''), end: String(found.end ?? ''), location: String(found.location ?? ''), notes: String(found.notes ?? ''), calendar: String(found.calendar ?? ''), attendees: (found.attendees as string[] | undefined) ?? [], recurring: found.recurring === true } : undefined;
  }, now: () => clock });
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const addEvent = (extra: Record<string, unknown> = {}) => tool('calendar_add').run({ title: 'Design review', start: '2027-01-05T10:00:00+11:00', end: '2027-01-05T11:00:00+11:00', location: 'Room 2', notes: 'Bring the mock-ups', ...extra }, ctx);

describe('calendar undo', () => {
  it('offers Undo on an added event, and says plainly when guests were invited', async () => {
    const outcome = await addEvent({ invitees: ['sam@example.com'] });
    expect(outcome.text).toMatch(/Reply Undo to take it back for 30 days/);
    expect(outcome.text).toMatch(/Invitations already sent cannot be taken back/);
  });

  it('undoing an add deletes the event, and only after a yes: the undo asks as a delete', async () => {
    await addEvent();
    const assessed = await tool('calendar_undo').assess!({}, { private: false });
    expect(assessed.kind).toBe('delete');
    expect(assessed.preview).toMatch(/Delete the event Tic added: “Design review”/);
    const result = await tool('calendar_undo').run({}, ctx);
    expect(result.failed).toBeFalsy();
    expect(events.size).toBe(0);
    expect((await tool('calendar_undo').run({}, ctx)).text).toMatch(/Nothing to take back/);
  });

  it('leaves an added event alone when it has changed since Tic added it', async () => {
    await addEvent();
    events.set('EV1', { ...events.get('EV1')!, title: 'Moved by someone else' });
    const result = await tool('calendar_undo').run({}, ctx);
    expect(result.text).toMatch(/has changed since Tic added it, so it is left as it is/);
    expect(events.get('EV1')?.title).toBe('Moved by someone else');
  });

  it('says the event is already gone, rather than failing, when it was deleted elsewhere', async () => {
    await addEvent();
    events.delete('EV1');
    expect((await tool('calendar_undo').run({}, ctx)).text).toMatch(/already gone/);
  });

  it('undoing a removal adds the event back from the copy taken before it went, with a new id', async () => {
    await addEvent();
    events.set('EV1', { title: 'Design review', start: '2027-01-05T10:00:00+11:00', end: '2027-01-05T11:00:00+11:00', location: 'Room 2', notes: 'Bring the mock-ups', calendar: 'Work' });
    const removed = await tools.find((item) => item.spec.name === 'calendar_delete')!.run({ id: 'EV1' }, ctx);
    expect(removed.text).toMatch(/Reply Undo to add it back/);
    expect(events.size).toBe(0);
    const assessed = await tool('calendar_undo').assess!({}, { private: false });
    expect(assessed.kind).toBe('change');
    const back = await tool('calendar_undo').run({}, ctx);
    expect(back.failed).toBeFalsy();
    const [restored] = [...events.values()];
    expect(restored).toMatchObject({ title: 'Design review', location: 'Room 2', notes: 'Bring the mock-ups', start: '2027-01-05T10:00:00+11:00' });
    expect([...events.keys()]).not.toContain('EV1');
  });

  it('keeps only 30 days: an older change is not offered', async () => {
    await addEvent();
    clock += (CHANGE_UNDO_DAYS + 1) * 86_400_000;
    expect(await openChange(TIC, undefined, clock, 'calendar')).toBeUndefined();
    expect((await tool('calendar_undo').run({}, ctx)).text).toMatch(/Nothing to take back/);
  });

  it('reminders get no undo: the only undo tool added is for calendar changes', () => {
    const names = tools.map((item) => item.spec.name);
    expect(names).toEqual(expect.arrayContaining(['reminder_add', 'reminder_done']));
    expect(names.filter((name) => /undo/.test(name))).toEqual(['calendar_undo']);
    expect(names).toContain('calendar_undo');
    const reminderDone = tools.find((item) => item.spec.name === 'reminder_done')!;
    expect(reminderDone.spec.description).not.toMatch(/undo/i);
  });
});

describe('putting a removed event back, and what cannot come back', () => {
  it('puts it back in its own calendar, and says what did not come back', async () => {
    await addEvent({ title: 'Family dinner', calendar: undefined });
    events.set('EV1', { ...events.get('EV1')!, calendar: 'Family', attendees: ['sam@example.com'], recurring: false });
    await tools.find((item) => item.spec.name === 'calendar_delete')!.run({ id: 'EV1' }, ctx);
    expect(events.size).toBe(0);
    const back = await tool('calendar_undo').run({}, ctx);
    expect(back.failed).toBeFalsy();
    const [restored] = [...events.values()];
    expect(restored).toMatchObject({ title: 'Family dinner', calendar: 'Family' });
    expect(back.text).toMatch(/back to your Family calendar/);
    expect(back.text).toMatch(/Not put back: the guests \(sam@example\.com\), who are not invited again; the alerts/);
  });

  it('says plainly when the calendar is gone, and leaves the change open', async () => {
    await addEvent();
    events.set('EV1', { ...events.get('EV1')!, calendar: 'Gone' });
    await tools.find((item) => item.spec.name === 'calendar_delete')!.run({ id: 'EV1' }, ctx);
    // The calendar named in the copy is no longer there, so nothing is added to another one.
    const result = await tool('calendar_undo').run({}, ctx);
    expect(result.failed).toBe(true);
    expect(result.text).toMatch(/is not there any more, so the event was not added/);
    expect(events.size).toBe(0);
  });

  it('warns before removing a repeating event, and says the repeats cannot come back', async () => {
    await addEvent();
    events.set('EV1', { ...events.get('EV1')!, recurring: true });
    const deleteTool = tools.find((item) => item.spec.name === 'calendar_delete')!;
    const detail = await deleteTool.detail!({ id: 'EV1' });
    expect(detail).toMatch(/It repeats: deleting it removes every repeat, and Tic cannot bring the repeats back/);
    const done = await deleteTool.run({ id: 'EV1' }, ctx);
    expect(done.text).toMatch(/every repeat is gone/);
  });
});

describe('calendar undo when Calendar cannot be read', () => {
  const unreadable = () => {
    const failing = async () => {
      throw new Error('Calendar did not answer');
    };
    return withCalendarUndo(TIC, base, { snapshot: failing, now: () => clock });
  };

  it('does not say an event is gone, or close the change, when Calendar cannot be read', async () => {
    const added = await addEvent();
    expect(added.failed).toBeFalsy();
    const outcome = await unreadable().find((item) => item.spec.name === 'calendar_undo')!.run({}, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).not.toMatch(/already gone/);
    expect(await openChange(TIC, undefined, clock, 'calendar')).toMatchObject({ kind: 'calendar_added' });
    expect(events.size).toBe(1);
  });

  it('does not remove an event when its copy cannot be taken first, so nothing is lost without an undo', async () => {
    await addEvent();
    const [id] = [...events.keys()];
    const removal = unreadable().find((item) => item.spec.name === 'calendar_delete')!;
    const outcome = await removal.run({ id: id! }, ctx);
    expect(outcome.failed).toBe(true);
    expect(events.has(id!)).toBe(true);
  });
});
