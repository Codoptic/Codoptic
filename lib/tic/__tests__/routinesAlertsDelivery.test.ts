/** Where a routine's result goes, the quiet-hours and notify-switch rules that still apply, and the streak alert through the service. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers/types';
import { RETRY_WAIT, createRoutine, runRoutineNow } from '../routines';
import { saveSettings } from '../settings';
import { runRoutine } from '../service';
import { stopTurn } from '../live';
import { firstTic } from '../store';
import type { Routine } from '../types';

const hooks = vi.hoisted(() => ({
  turn: null as null | (() => Promise<AssistantTurn>),
  push: vi.fn(async (_note: unknown) => 1),
  telegram: vi.fn(async (_id: string, _text: string) => true),
  email: vi.fn(async (_id: string, _title: string, _text: string) => true),
}));

vi.mock('../model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model')>();
  return {
    ...actual,
    localSession: async () => null,
    ticModel: () => async () => {
      if (!hooks.turn) throw new Error('no fake model set');
      return hooks.turn();
    },
  };
});
vi.mock('../connectors/mcp', () => ({
  mcpTools: async () => [],
  serverCatalogue: async () => ({ built: [], failed: 0, remote: 0, waiting: 0, details: [] }),
  offerFrom: () => ({ tools: [], summary: [], details: [] }),
  appTools: async () => [],
}));
vi.mock('../learn', () => ({ scheduleLearning: () => undefined }));
vi.mock('@/lib/remote/push', () => ({ pushToPhones: (note: unknown) => hooks.push(note) }));
vi.mock('../channels/telegram', () => ({ sendToOwner: (id: string, text: string) => hooks.telegram(id, text), startTelegram: () => undefined, adoptEnvToken: async () => false }));
vi.mock('../channels/email', () => ({ sendEmailToOwner: (id: string, title: string, text: string) => hooks.email(id, title, text), startEmail: () => undefined }));

const savedDir = process.env.CODOPTIC_STATE_DIR;
let dir: string;
let ticId: string;

const says = (text: string) => async (): Promise<AssistantTurn> => ({ text, toolCalls: [], stopReason: 'end_turn' });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-delivery-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  RETRY_WAIT.ms = 0;
  ticId = (await firstTic()).id;
  hooks.turn = says('Done.');
  hooks.push.mockClear();
  hooks.push.mockResolvedValue(1);
  hooks.telegram.mockClear();
  hooks.email.mockClear();
  // Quiet hours hold results in the default settings; each test turns them on when it means to.
  await saveSettings(ticId, { quiet: null });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
});

const routine = (extra: Partial<Routine> = {}): Routine => ({ id: 'r_check', kind: 'routine', title: 'Check mail', instruction: 'Check mail', timing: { kind: 'daily', time: '07:30' }, enabled: true, createdAt: 0, nextAt: null, failures: 0, ...extra });

describe('a routine result goes where its channel points', () => {
  it('stays in the app when the channel is app only', async () => {
    expect(await runRoutine(ticId, routine({ channel: 'app' }))).toEqual({ outcome: 'ran' });
    expect(hooks.push).not.toHaveBeenCalled();
    expect(hooks.telegram).not.toHaveBeenCalled();
    expect(hooks.email).not.toHaveBeenCalled();
  });

  it('goes to the phone only when the channel is phone', async () => {
    expect(await runRoutine(ticId, routine({ channel: 'phone' }))).toEqual({ outcome: 'ran' });
    expect(hooks.push).toHaveBeenCalledTimes(1);
    expect(hooks.telegram).not.toHaveBeenCalled();
  });

  it('says it stayed in the app when no phone is paired', async () => {
    hooks.push.mockResolvedValue(0);
    expect(await runRoutine(ticId, routine({ channel: 'phone' }))).toEqual({ outcome: 'ran', note: 'No phone is paired, so it stayed in the app.' });
  });

  it('says it stayed in the app when Telegram is not set up, and sends to Telegram once it is', async () => {
    expect(await runRoutine(ticId, routine({ channel: 'telegram' }))).toEqual({ outcome: 'ran', note: 'Telegram is not set up, so it stayed in the app.' });
    expect(hooks.telegram).not.toHaveBeenCalled();
    await saveSettings(ticId, { telegram: { on: true } });
    expect(await runRoutine(ticId, routine({ channel: 'telegram' }))).toEqual({ outcome: 'ran' });
    expect(hooks.telegram).toHaveBeenCalledTimes(1);
    expect(hooks.push).not.toHaveBeenCalled();
  });

  it('goes to email only when the channel is email and email is set up', async () => {
    await saveSettings(ticId, { email: { on: true } });
    expect(await runRoutine(ticId, routine({ channel: 'email' }))).toEqual({ outcome: 'ran' });
    expect(hooks.email).toHaveBeenCalledTimes(1);
    expect(hooks.push).not.toHaveBeenCalled();
    expect(hooks.telegram).not.toHaveBeenCalled();
  });

  it('says the same thing when a chat channel fails under "all" as it does when that channel is named', async () => {
    await saveSettings(ticId, { telegram: { on: true } });
    hooks.telegram.mockResolvedValueOnce(false);
    expect(await runRoutine(ticId, routine())).toEqual({ outcome: 'ran', note: 'Telegram did not take it, so it stayed in the app.' });
    hooks.telegram.mockResolvedValueOnce(false);
    expect(await runRoutine(ticId, routine({ channel: 'telegram' }))).toEqual({ outcome: 'ran', note: 'Telegram did not take it, so it stayed in the app.' });
  });

  it('keeps the old behaviour when no channel is chosen: the phone and every chat channel set up', async () => {
    await saveSettings(ticId, { telegram: { on: true } });
    expect(await runRoutine(ticId, routine())).toEqual({ outcome: 'ran' });
    expect(hooks.push).toHaveBeenCalledTimes(1);
    expect(hooks.telegram).toHaveBeenCalledTimes(1);
  });

  it('under "all", quiet hours hold the chat channels too, and say so', async () => {
    await saveSettings(ticId, { quiet: { from: '00:00', to: '23:59' }, telegram: { on: true } });
    expect(await runRoutine(ticId, routine())).toEqual({ outcome: 'ran', note: 'Quiet hours, so it waited in the app.' });
    expect(hooks.telegram).not.toHaveBeenCalled();
    expect(hooks.push).not.toHaveBeenCalled();
  });

  it('holds an outside channel in quiet hours, and says so; a reminder is not held', async () => {
    await saveSettings(ticId, { quiet: { from: '00:00', to: '23:59' }, telegram: { on: true } });
    expect(await runRoutine(ticId, routine({ channel: 'phone' }))).toEqual({ outcome: 'ran', note: 'Quiet hours, so it waited in the app.' });
    expect(hooks.push).not.toHaveBeenCalled();
    await runRoutine(ticId, routine({ kind: 'reminder', channel: 'telegram', instruction: 'Call Sam', title: 'Call Sam' }));
    expect(hooks.telegram).toHaveBeenCalledTimes(1);
  });

  it('respects the notify switch for briefs', async () => {
    await saveSettings(ticId, { notify: { briefs: false, checkins: true, reminders: true, approvals: true } });
    expect(await runRoutine(ticId, routine({ kind: 'brief', channel: 'phone' }))).toEqual({ outcome: 'ran' });
    expect(hooks.push).not.toHaveBeenCalled();
  });
});

describe('the alert when a routine is turned off', () => {
  it('reaches the phone once, with the reason, through the service', async () => {
    hooks.turn = async () => { throw new Error('model down'); };
    RETRY_WAIT.ms = 0;
    const made = await createRoutine(ticId, { kind: 'routine', title: 'Overdue invoices', instruction: 'List overdue invoices', timing: { kind: 'daily', time: '07:30' }, channel: 'app' });
    for (let i = 0; i < 4; i += 1) await runRoutineNow(ticId, made.id, runRoutine);
    expect(hooks.push).toHaveBeenCalledTimes(1);
    expect(hooks.push.mock.calls[0]?.[0]).toMatchObject({ title: 'Overdue invoices is off', body: expect.stringContaining('Last reason: Tic could not finish it.') });
  });
});

describe('a stop is not a failure', () => {
  it('a run the person stopped is skipped with a plain reason, keeps the streak, and sends no alert', async () => {
    RETRY_WAIT.ms = 0;
    const made = await createRoutine(ticId, { kind: 'routine', title: 'Overdue invoices', instruction: 'List overdue invoices', timing: { kind: 'daily', time: '07:30' }, channel: 'app' });
    hooks.turn = async () => { throw new Error('model down'); };
    for (let i = 0; i < 2; i += 1) await runRoutineNow(ticId, made.id, runRoutine);
    hooks.turn = async () => { stopTurn(ticId); return { text: 'Partly done.', toolCalls: [], stopReason: 'end_turn' }; };
    expect(await runRoutineNow(ticId, made.id, runRoutine)).toMatchObject({ outcome: 'skipped', note: 'Stopped by you.' });
    expect(hooks.push).not.toHaveBeenCalled();
    hooks.turn = async () => { throw new Error('model down'); };
    const third = await runRoutineNow(ticId, made.id, runRoutine);
    expect(third.note).toContain('Turned off after 3 failures in a row');
    expect(hooks.push).toHaveBeenCalledTimes(1);
  });
});
