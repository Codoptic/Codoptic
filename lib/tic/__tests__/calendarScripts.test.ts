import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appleTools, calendarSnapshot, type JxaRunner } from '../connectors/apple';
import { dayNameOf, withCalendarUndo } from '../undo/calendar';
import type { ToolContext } from '../tool';

/**
 * Runs the real scripts against a stand-in for Calendar that has only what Calendar has. The other tests answer in the script's
 * place, so two faults passed them all: a script that could not be read, and a command Calendar does not know
 * (`defaultCalendar`). On a real Mac no event could be added, deleted or taken back (31 Dec 2026).
 */
interface FakeEvent { uid: string; summary: string; startDate: Date; endDate: Date; location?: string; description?: string; guests?: string[]; unreadable?: boolean }
interface FakeCalendar { name: string; writable: boolean; events: FakeEvent[] }

let calendars: FakeCalendar[];
let made: number;

const eventOf = (calendar: FakeCalendar, event: FakeEvent) => ({
  uid: () => event.uid,
  summary: () => event.summary,
  startDate: () => event.startDate,
  endDate: () => event.endDate,
  location: () => event.location ?? null,
  description: () => event.description ?? null,
  attendees: () => { if (event.unreadable) throw new Error('no answer'); return (event.guests ?? []).map((email) => ({ email: () => email })); },
  recurrence: () => null,
  remove: () => calendar.events.splice(calendar.events.indexOf(event), 1),
});

function application(name: string) {
  if (name !== 'Calendar') throw new Error(`No app ${name}`);
  const one = (calendar: FakeCalendar) => ({
    name: () => calendar.name,
    writable: () => calendar.writable,
    events: {
      whose: (rule: { uid?: string }) => () => calendar.events.filter((event) => event.uid === rule.uid).map((event) => eventOf(calendar, event)),
      push: (event: { bind(calendar: FakeCalendar): void }) => event.bind(calendar),
    },
  });
  const list = () => calendars.map(one);
  Object.defineProperty(list, 'name', { value: () => calendars.map((calendar) => calendar.name) });
  Object.assign(list, { writable: () => calendars.map((calendar) => calendar.writable) }, calendars.map(one));
  return {
    calendars: list,
    Event: (props: Omit<FakeEvent, 'uid'>) => {
      const event: FakeEvent = { ...props, uid: '' };
      return { bind: (calendar: FakeCalendar) => { made += 1; event.uid = `EV${made}`; calendar.events.push(event); }, uid: () => event.uid, attendees: { push: (guest: { email: string }) => (event.guests = [...(event.guests ?? []), guest.email]) } };
    },
    Attendee: (props: Record<string, string>) => {
      // Calendar's guest has an email, a display name and a status, and refuses any other word.
      if (!Object.keys(props).every((key) => ['email', 'displayName', 'participationStatus'].includes(key))) throw new Error("Can't get object.");
      return props;
    },
    delete: (event: { remove(): void }) => event.remove(),
  };
}

const runner: JxaRunner = async (script, args) => (new Function('Application', `${script}\nreturn run;`)(application) as (argv: string[]) => string)(args);
const ctx: ToolContext = { ticId: 'tic_scripts1', via: 'mac' };
const tools = () => withCalendarUndo(ctx.ticId, appleTools(true, runner), { snapshot: (id) => calendarSnapshot(id, runner) });
const tool = (name: string) => tools().find((item) => item.spec.name === name)!;
const review = { title: 'Design review', start: '2027-01-02T09:00:00+11:00', end: '2027-01-02T10:00:00+11:00' };
const all = () => calendars.flatMap((calendar) => calendar.events.map((event) => `${calendar.name}: ${event.summary}`));

let state: string;
beforeEach(async () => {
  state = await mkdtemp(path.join(os.tmpdir(), 'tic-cal-scripts-'));
  process.env.CODOPTIC_STATE_DIR = state;
  made = 0;
  calendars = [{ name: 'Holidays', writable: false, events: [] }, { name: 'Home', writable: true, events: [] }, { name: 'Club', writable: true, events: [] }];
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('the real calendar scripts', () => {
  it('add an event to the first calendar that takes events, and say which', async () => {
    const outcome = await tool('calendar_add').run(review, ctx);
    expect(outcome.failed).toBeFalsy();
    expect(outcome.text).toContain('to the Home calendar');
    expect(all()).toEqual(['Home: Design review']);
  });

  it('add it to the calendar the person named, whatever its capitals', async () => {
    await tool('calendar_add').run({ ...review, calendar: 'club' }, ctx);
    expect(all()).toEqual(['Club: Design review']);
  });

  it('add nothing when the named calendar takes no events, and list the ones that do', async () => {
    const outcome = await tool('calendar_add').run({ ...review, calendar: 'Holidays' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('Home, Club');
    expect(all()).toEqual([]);
  });

  it('take an added event back', async () => {
    await tool('calendar_add').run(review, ctx);
    const outcome = await tool('calendar_undo').run({}, ctx);
    expect(outcome.failed).toBeFalsy();
    expect(all()).toEqual([]);
  });

  it('put a deleted event back in its own calendar', async () => {
    await tool('calendar_add').run({ ...review, calendar: 'Club' }, ctx);
    const removed = await tool('calendar_delete').run({ id: 'EV1' }, ctx);
    expect(removed.failed).toBeFalsy();
    expect(all()).toEqual([]);
    await tool('calendar_undo').run({}, ctx);
    expect(all()).toEqual(['Club: Design review']);
  });

  it('invite the guests by email, and see them on the event afterwards', async () => {
    const outcome = await tool('calendar_add').run({ ...review, invitees: ['sam@example.com'] }, ctx);
    expect(outcome.text).toContain('Invitations were sent');
    expect((await calendarSnapshot('EV1', runner))?.attendees).toEqual(['sam@example.com']);
  });

  it('never call an event with guests, or guests that cannot be read, one that can be put back', async () => {
    await tool('calendar_add').run({ ...review, invitees: ['sam@example.com'] }, ctx);
    await tool('calendar_add').run({ ...review, title: 'Other' }, ctx);
    calendars[1]!.events[1]!.unreadable = true;
    for (const id of ['EV1', 'EV2']) expect((await tool('calendar_delete').assess!({ id }, {})).asked).toMatchObject({ reversible: false });
  });

  it('do not tell the person a deletion is for good when Tic can add the event back', async () => {
    await tool('calendar_add').run(review, ctx);
    const asked = await tool('calendar_delete').assess!({ id: 'EV1' }, {});
    expect(`${asked.preview} ${await tool('calendar_delete').detail!({ id: 'EV1' })}`).not.toMatch(/cannot/);
    expect(asked.preview).toContain('add it back for 30 days');
  });
});

describe('the day an event falls on', () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it('is the day on the person’s own clock when Calendar gives the time in UTC', () => {
    process.env.TZ = 'Australia/Sydney';
    expect(dayNameOf('2027-01-01T22:00:00.000Z')).toBe('Saturday');
    process.env.TZ = 'America/New_York';
    expect(dayNameOf('2027-01-03T02:00:00.000Z')).toBe('Saturday');
  });

  it('is the date as written when the time has its own offset', () => {
    process.env.TZ = 'America/New_York';
    expect(dayNameOf('2027-01-02T09:00:00+11:00')).toBe('Saturday');
  });
});
