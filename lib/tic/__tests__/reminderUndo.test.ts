import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appleTools, type JxaRunner } from '../connectors/apple';
import { withReminderUndo } from '../undo/reminders';
import { withCalendarUndo } from '../undo/calendar';
import { CHANGE_UNDO_DAYS } from '../undo/changes';
import type { TicTool, ToolContext } from '../tool';

const TIC = 'tic_rem_undo';
const ctx: ToolContext = { ticId: TIC, via: 'phone' };
const dirs: string[] = [];
let store: Map<string, { title: string; due: string; notes: string; list: string; completed: boolean }>;
let counter: number;
let clock: number;
let tools: TicTool[];

/** A fake Reminders app: keeps reminders in memory and answers the scripts the connector uses. */
const fakeReminders: JxaRunner = async (script, args) => {
  const input = JSON.parse(args[0] ?? '{}') as Record<string, unknown>;
  if (script.includes('rem.Reminder(props)')) {
    counter += 1;
    const id = `REM${counter}`;
    store.set(id, { title: String(input.title ?? ''), due: String(input.due ?? ''), notes: String(input.notes ?? ''), list: 'Reminders', completed: false });
    return JSON.stringify({ id });
  }
  if (script.includes('found[0].completed = true')) {
    const item = store.get(String(input.id));
    if (!item) return JSON.stringify({ done: false });
    item.completed = true;
    return JSON.stringify({ done: true, title: item.title });
  }
  if (script.includes('/* reminder-find */')) {
    const item = store.get(String(input.id));
    return JSON.stringify(item ? { id: input.id, ...item } : {});
  }
  if (script.includes('/* reminder-delete */')) {
    const item = store.get(String(input.id));
    if (!item) return JSON.stringify({ deleted: false });
    store.delete(String(input.id));
    return JSON.stringify({ deleted: true, title: item.title });
  }
  if (script.includes('/* reminder-reopen */')) {
    const item = store.get(String(input.id));
    if (!item) return JSON.stringify({ reopened: false });
    item.completed = false;
    return JSON.stringify({ reopened: true, title: item.title });
  }
  return JSON.stringify([]);
};

beforeEach(async () => {
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-rem-undo-'));
  dirs.push(state);
  process.env.CODOPTIC_STATE_DIR = state;
  store = new Map();
  counter = 0;
  clock = Date.parse('2026-12-31T09:00:00Z');
  tools = withReminderUndo(TIC, withCalendarUndo(TIC, appleTools(true, fakeReminders), { snapshot: async () => undefined, now: () => clock }), { runner: fakeReminders, now: () => clock });
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const tool = (name: string) => tools.find((item) => item.spec.name === name)!;

describe('reminder undo', () => {
  it('a reminder Tic added is deleted by Undo, with no extra question beyond the undo itself', async () => {
    const added = await tool('reminder_add').run({ title: 'Call the vendor', due: '2027-01-05T09:00:00+11:00' }, ctx);
    expect(added.text).toMatch(/Reply Undo to take it back for 30 days/);
    expect(store.size).toBe(1);
    const assessed = await tool('reminder_undo').assess!({}, { private: false });
    expect(assessed.kind).toBe('change');
    expect(assessed.preview).toMatch(/Delete the reminder Tic added: “Call the vendor”/);
    const undone = await tool('reminder_undo').run({}, ctx);
    expect(undone.failed).toBeFalsy();
    expect(store.size).toBe(0);
    expect((await tool('reminder_undo').run({}, ctx)).text).toMatch(/Nothing to take back/);
  });

  it('leaves the reminder alone when it has been edited since Tic added it', async () => {
    await tool('reminder_add').run({ title: 'Call the vendor' }, ctx);
    store.get('REM1')!.title = 'Call the vendor about the contract';
    const result = await tool('reminder_undo').run({}, ctx);
    expect(result.text).toMatch(/has changed since Tic made the change, so it is left as it is/);
    expect(store.has('REM1')).toBe(true);
  });

  it('a reminder Tic marked done is marked not done again', async () => {
    await tool('reminder_add').run({ title: 'Send the budget' }, ctx);
    const done = await tool('reminder_done').run({ id: 'REM1' }, ctx);
    expect(done.text).toMatch(/Reply Undo to mark it not done again/);
    expect(store.get('REM1')!.completed).toBe(true);
    const assessed = await tool('reminder_undo').assess!({}, { private: false });
    expect(assessed.preview).toMatch(/Mark the reminder “Send the budget” not done again/);
    await tool('reminder_undo').run({}, ctx);
    expect(store.get('REM1')!.completed).toBe(false);
  });

  it('says so when the reminder is already gone or already not done', async () => {
    await tool('reminder_add').run({ title: 'One' }, ctx);
    await tool('reminder_done').run({ id: 'REM1' }, ctx);
    store.get('REM1')!.completed = false;
    expect((await tool('reminder_undo').run({}, ctx)).text).toMatch(/already not done/);
    await tool('reminder_add').run({ title: 'Two' }, ctx);
    store.delete('REM2');
    expect((await tool('reminder_undo').run({}, ctx)).text).toMatch(/already gone/);
  });

  it('is refused after 30 days', async () => {
    await tool('reminder_add').run({ title: 'Old' }, ctx);
    clock += (CHANGE_UNDO_DAYS + 1) * 86_400_000;
    expect((await tool('reminder_undo').run({}, ctx)).text).toMatch(/Nothing to take back/);
    expect(store.has('REM1')).toBe(true);
  });

  it('a calendar undo does not take back a reminder', async () => {
    await tool('reminder_add').run({ title: 'Only a reminder' }, ctx);
    const calendarUndo = tools.find((item) => item.spec.name === 'calendar_undo')!;
    expect((await calendarUndo.run({}, ctx)).text).toMatch(/Nothing to take back in the calendar/);
    expect(store.has('REM1')).toBe(true);
  });
});

describe('reminder undo when Reminders cannot be read or changed', () => {
  /** The same fake app, but every script fails the way a permission refusal or a timeout does. */
  const broken: JxaRunner = async (script, args) => {
    if (script.includes('/* reminder-find */') || script.includes('/* reminder-delete */') || script.includes('/* reminder-reopen */') || script.includes('found[0].completed = true')) {
      throw Object.assign(new Error('not authorised to send Apple events'), { stderr: 'Not authorized to send Apple events to Reminders. (-1743)' });
    }
    return fakeReminders(script, args);
  };
  const withBroken = () => withReminderUndo(TIC, withCalendarUndo(TIC, appleTools(true, fakeReminders), { snapshot: async () => undefined, now: () => clock }), { runner: broken, now: () => clock });

  it('does not say a reminder is gone, or close the change, when Reminders cannot be read', async () => {
    const added = await tool('reminder_add').run({ title: 'Renew passport', due: '2027-01-05T09:00:00+11:00' }, ctx);
    expect(added.failed).toBeFalsy();
    const undo = withBroken().find((item) => item.spec.name === 'reminder_undo')!;
    const outcome = await undo.run({}, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).not.toMatch(/already gone/);
    expect(store.size).toBe(1);
  });

  it('does not mark a reminder done when its state cannot be read first, so the change is never lost', async () => {
    await tool('reminder_add').run({ title: 'Pay the rates', due: '2027-01-05T09:00:00+11:00' }, ctx);
    const [id] = [...store.keys()];
    const done = withBroken().find((item) => item.spec.name === 'reminder_done')!;
    const outcome = await done.run({ id: id! }, ctx);
    expect(outcome.failed).toBe(true);
    expect(store.get(id!)?.completed).toBe(false);
  });

  it('reports a failed delete plainly instead of throwing', async () => {
    await tool('reminder_add').run({ title: 'Book the car', due: '2027-01-05T09:00:00+11:00' }, ctx);
    const undo = withBroken().find((item) => item.spec.name === 'reminder_undo')!;
    await expect(undo.run({}, ctx)).resolves.toMatchObject({ failed: true });
  });
});
