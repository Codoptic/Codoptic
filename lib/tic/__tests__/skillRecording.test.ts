/** "Show Tic how": one tab watched, what is kept, auto-stop, the reasons it cannot start, and drafting with its fallback. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserDriver, BrowserId, TabBrief } from '@/lib/browser-bridge/types';
import { BrowserError } from '@/lib/browser-bridge/types';
import { pickDriver } from '@/lib/browser-bridge/session';
import { readBrowserSettings } from '@/lib/browser-bridge/install';
import { linkStatus } from '@/lib/browser-bridge/bridge';
import { asksToWatch, offerRecording, SKIPPED_LINE, parseLines, RECORD_MS, RecordingError, discardRecording, draftFromRecording, lineOf, recordingOf, startRecording, stopRecording, stepsMarkdown, writeSteps, __sessionsForTest } from '../skillRecording';
import { keepSkill, listSkills, stashDraft } from '../skills';
import { firstTic, readThread } from '../store';
import { performTicAction } from '../api';
import { scripted, turn, useStateDir } from './adversary-harness';

vi.mock('@/lib/browser-bridge/session', () => ({ pickDriver: vi.fn() }));
vi.mock('@/lib/browser-bridge/install', () => ({ readBrowserSettings: vi.fn(() => ({ defaultBrowser: 'chrome', connected: [], safari: false })) }));
vi.mock('@/lib/browser-bridge/bridge', () => ({ linkStatus: vi.fn(() => ({ connected: true, paused: false, extension: '1.5.0', profiles: 1 })) }));

useStateDir();

interface Fake extends BrowserDriver {
  calls: Array<{ method: string; params?: Record<string, unknown> }>;
  emit(tabId: number, message: Record<string, unknown>): void;
  listeners: Map<number, Set<(message: Record<string, unknown>) => void>>;
}

/** A browser that shares the given tabs and answers the recording calls. */
function fakeBrowser(tabs: TabBrief[], options: { browser?: BrowserId; recordError?: BrowserError; noTabs?: boolean; hasTabs?: boolean } = {}): Fake {
  const listeners = new Map<number, Set<(message: Record<string, unknown>) => void>>();
  const calls: Fake['calls'] = [];
  const driver: Fake = {
    browser: options.browser ?? 'chrome',
    realInput: true,
    calls,
    listeners,
    emit(tabId, message) { for (const listener of listeners.get(tabId) ?? []) listener(message); },
    async call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      calls.push({ method, params });
      if (method === 'tabs') return (options.noTabs ? [] : tabs) as T;
      if (method === 'record' && params?.on === true && options.recordError) throw options.recordError;
      return { ok: true } as T;
    },
    onTab: (tabId, listener) => {
      const set = listeners.get(tabId) ?? new Set();
      set.add(listener);
      listeners.set(tabId, set);
      return () => set.delete(listener);
    },
  };
  return driver;
}

const ONE = [{ tabId: 7, url: 'https://shop.example.com/cart?token=abc#x', title: 'Cart' }];
const TWO = [...ONE, { tabId: 9, url: 'https://crm.example.org/clients', title: 'CRM' }];

let browser: Fake;
beforeEach(() => {
  __sessionsForTest().clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  browser = fakeBrowser(ONE);
  vi.mocked(pickDriver).mockImplementation(() => browser);
  vi.mocked(linkStatus).mockImplementation(() => ({ connected: true, paused: false, extension: '1.5.0', profiles: 1 }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.mocked(pickDriver).mockReset();
});

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RecordingError) return error.code;
    throw error;
  }
  return 'none';
}

describe('what is kept: only the steps the rules allow', () => {
  it('drops typed values, secret fields, query strings and anything else the browser sends that is not a step', async () => {
    const tic = await firstTic();
    await startRecording(tic.id, 'mac');
    browser.emit(7, { event: 'rec', tabId: 7, step: { kind: 'page', address: 'https://shop.example.com/cart?token=abc#x' } });
    browser.emit(7, { event: 'rec', tabId: 7, step: { kind: 'fill', label: 'Client name', value: 'Jane Smith' } });
    browser.emit(7, { event: 'rec', tabId: 7, step: { kind: 'fill', label: 'Card number' } });
    browser.emit(7, { event: 'rec', tabId: 7, step: { kind: 'click', role: 'button', name: 'Save' } });
    browser.emit(7, { event: 'rec', tabId: 7, step: { kind: 'click', role: 'textbox', name: 'Notes' } });
    browser.emit(7, { event: 'rec', tabId: 7, step: { kind: 'choose', role: 'combobox', name: 'Plan', choice: 'Pro' } });
    const view = await stopRecording(tic.id);
    expect(view?.state).toBe('review');
    if (view?.state !== 'review') return;
    // A private-looking step stays as a placeholder line, so the how-to has no hole in it.
    expect(view.lines.map((line) => line.text)).toEqual([
      'Open https://shop.example.com/cart',
      SKIPPED_LINE,
      SKIPPED_LINE,
      'Click “Save” (button)',
      'Choose “Pro” for “Plan”',
    ]);
    expect(JSON.stringify(view)).not.toContain('Jane');
    expect(JSON.stringify(view)).not.toContain('token');
  });
});

describe('one tab only', () => {
  it('asks which tab when more than one is shared, and watches only the one picked', async () => {
    browser = fakeBrowser(TWO);
    const tic = await firstTic();
    await expect(startRecording(tic.id, 'mac')).rejects.toMatchObject({ code: 'choose', tabs: [{ tabId: 7, host: 'shop.example.com' }, { tabId: 9, host: 'crm.example.org' }] });
    await startRecording(tic.id, 'mac', { tab: 9 });
    expect(browser.calls.filter((c) => c.method === 'record').map((c) => c.params)).toEqual([{ tabId: 9, on: true }]);
    browser.emit(7, { event: 'rec', tabId: 7, step: { kind: 'click', role: 'button', name: 'Other tab' } });
    browser.emit(9, { event: 'rec', tabId: 9, step: { kind: 'click', role: 'button', name: 'Kept' } });
    const view = await stopRecording(tic.id);
    expect(view?.state === 'review' ? view.lines.map((line) => line.text) : []).toEqual(['Click “Kept” (button)']);
  });
  it('refuses a second recording while one is running', async () => {
    const tic = await firstTic();
    await startRecording(tic.id, 'mac');
    expect(await reasonOf(startRecording(tic.id, 'mac'))).toBe('busy');
  });
  it('refuses a tab that is not shared any more', async () => {
    const tic = await firstTic();
    expect(await reasonOf(startRecording(tic.id, 'mac', { tab: 99 }))).toBe('noTab');
  });
});

describe('it stops by itself, and says why', () => {
  it('stops after ten minutes, tells the browser, and keeps the steps for the review', async () => {
    const tic = await firstTic();
    await startRecording(tic.id, 'mac');
    browser.emit(7, { event: 'rec', tabId: 7, step: { kind: 'click', role: 'button', name: 'Go' } });
    vi.advanceTimersByTime(RECORD_MS - 1);
    expect(recordingOf(tic.id)?.state).toBe('recording');
    vi.advanceTimersByTime(1);
    const view = recordingOf(tic.id);
    expect(view).toMatchObject({ state: 'review', why: 'timeout' });
    expect(browser.calls.at(-1)).toEqual({ method: 'record', params: { tabId: 7, on: false } });
  });
  it('stops when the tab closes', async () => {
    const tic = await firstTic();
    await startRecording(tic.id, 'mac');
    browser.emit(7, { event: 'recStopped', tabId: 7, why: 'closed' });
    expect(recordingOf(tic.id)).toMatchObject({ state: 'review', why: 'closed' });
  });
  it('stops when the bridge to the browser goes', async () => {
    const tic = await firstTic();
    await startRecording(tic.id, 'mac');
    browser.emit(7, { event: 'cdpGone', tabId: 7 });
    expect(recordingOf(tic.id)).toMatchObject({ state: 'review', why: 'bridge' });
    expect(browser.calls.some((c) => c.method === 'record' && c.params?.on === false)).toBe(false);
  });
  it('stops after a long run of steps, so nothing grows without end', async () => {
    const tic = await firstTic();
    await startRecording(tic.id, 'mac');
    for (let i = 0; i < 150; i += 1) browser.emit(7, { event: 'rec', tabId: 7, step: { kind: 'click', role: 'button', name: `Step ${i}` } });
    expect(recordingOf(tic.id)).toMatchObject({ state: 'review', why: 'full' });
  });
});

describe('why it cannot start', () => {
  it('phone: says it records on the Mac', async () => {
    expect(await reasonOf(startRecording((await firstTic()).id, 'phone'))).toBe('phone');
  });
  it('Safari: says it cannot record, and that the steps can be written', async () => {
    vi.mocked(pickDriver).mockImplementation(() => fakeBrowser(ONE, { browser: 'safari' }));
    await expect(startRecording((await firstTic()).id, 'mac')).rejects.toThrow(/Safari cannot record/);
  });
  it('Safari as the default does not stop a recording in Chrome', async () => {
    vi.mocked(pickDriver).mockImplementation((wanted) => (wanted === 'safari' ? fakeBrowser(ONE, { browser: 'safari' }) : wanted === 'chrome' ? browser : (() => { throw new BrowserError('notConnected', 'not connected'); })()));
    vi.mocked(readBrowserSettings).mockReturnValue({ defaultBrowser: 'safari', connected: [], safari: true });
    const tic = await firstTic();
    await startRecording(tic.id, 'mac');
    expect(recordingOf(tic.id)).toMatchObject({ state: 'recording', browser: 'Google Chrome' });
    vi.mocked(readBrowserSettings).mockReturnValue({ defaultBrowser: 'chrome', connected: [], safari: false });
  });
  it('Safari alone says it cannot record', async () => {
    vi.mocked(pickDriver).mockImplementation((wanted) => { if (wanted === 'safari') return fakeBrowser(ONE, { browser: 'safari' }); throw new BrowserError('notConnected', 'not connected'); });
    vi.mocked(readBrowserSettings).mockReturnValue({ defaultBrowser: 'safari', connected: [], safari: true });
    expect(await reasonOf(startRecording((await firstTic()).id, 'mac'))).toBe('unsupported');
    vi.mocked(readBrowserSettings).mockReturnValue({ defaultBrowser: 'chrome', connected: [], safari: false });
  });
  it('not connected: passes the browser\'s own message on', async () => {
    vi.mocked(pickDriver).mockImplementation(() => { throw new BrowserError('notConnected', 'Chrome is not connected to Codoptic.'); });
    expect(await reasonOf(startRecording((await firstTic()).id, 'mac'))).toBe('notConnected');
  });
  it('an older extension: says how to update it', async () => {
    vi.mocked(linkStatus).mockImplementation(() => ({ connected: true, paused: false, extension: '1.4.0', profiles: 1 }));
    const tic = await firstTic();
    await expect(startRecording(tic.id, 'mac')).rejects.toThrow(/chrome:\/\/extensions/);
    expect(await reasonOf(startRecording(tic.id, 'mac'))).toBe('old');
  });
  it('no shared tab: says how to share one', async () => {
    browser = fakeBrowser([], { noTabs: true });
    expect(await reasonOf(startRecording((await firstTic()).id, 'mac'))).toBe('noTab');
  });
  it('an extension that does not know the call: treated as older', async () => {
    browser = fakeBrowser(ONE, { recordError: new BrowserError('unknown', 'old') });
    expect(await reasonOf(startRecording((await firstTic()).id, 'mac'))).toBe('old');
    expect(recordingOf((await firstTic()).id)).toBeNull();
  });
});

describe('the steps become a draft, and only Keep saves it', () => {
  it('writes the steps by hand when there is no recording (Safari, the phone)', async () => {
    const tic = await firstTic();
    expect(writeSteps(tic.id)).toEqual({ state: 'review', lines: [], why: 'written' });
    await discardRecording(tic.id);
    expect(recordingOf(tic.id)).toBeNull();
  });

  it('checks the lines again, marking a changing value in the steps', () => {
    expect(() => parseLines([{ text: 'two\nlines' }])).toThrow(/one short line/);
    expect(() => parseLines([])).toThrow(/at least one/);
    expect(() => parseLines(Array.from({ length: 61 }, () => ({ text: 'x' })))).toThrow(/at most 60/);
    const lines = parseLines([{ text: 'Open a page', varies: false }, { text: 'Fill in “Client name”', varies: true }]);
    expect(stepsMarkdown(lines)).toBe('1. Open a page\n2. Fill in “Client name” (changes each time)');
  });

  it('drafts with the model, keeps the outside and private flags, and writes nothing until Keep', async () => {
    const tic = await firstTic();
    writeSteps(tic.id);
    const { model, seen } = scripted([turn(JSON.stringify({ name: 'Add a client', when: 'When a new client signs up', steps: '1. Open the CRM.\n2. Add the client’s name.' }))]);
    const made = await draftFromRecording(tic.id, [{ text: 'Open https://crm.example.org/clients' }, { text: 'Fill in “Client name”', varies: true }], model);
    expect(made.draft).toMatchObject({ name: 'Add a client', outside: true, private: true });
    expect(seen[0]!.facts.private).toBe(true);
    expect(JSON.stringify(seen[0]!.messages)).toContain('(changes each time)');
    expect(await listSkills(tic.id)).toEqual([]);
    const kept = await keepSkill(tic.id, made.draft.draft, { name: made.draft.name, when: made.draft.when, steps: made.draft.steps });
    expect(kept).toMatchObject({ name: 'Add a client', outside: true, private: true });
    expect(await listSkills(tic.id)).toHaveLength(1);
  });

  it('at Keep, the person decides whether it holds private details: on by default, and their choice is kept', async () => {
    const tic = await firstTic();
    writeSteps(tic.id);
    const { model } = scripted([turn(JSON.stringify({ name: 'Add a client', when: 'When a client signs up', steps: '1. Open the CRM.' }))]);
    const made = await draftFromRecording(tic.id, [{ text: 'Open a page' }], model);
    expect(made.draft).toMatchObject({ private: true, outside: true, choosePrivate: true });
    const kept = await keepSkill(tic.id, made.draft.draft, { name: 'Add a client', when: '', steps: '1. Open the CRM.', private: false });
    expect(kept.private).toBeUndefined();
    expect(kept.outside).toBe(true);
  });

  it('a reply draft keeps its private flag: the choice is only offered for a recording', async () => {
    const tic = await firstTic();
    const id = stashDraft(tic.id, { name: 'Tidy', when: '', steps: '1. Open' }, { outside: false, private: true });
    const kept = await keepSkill(tic.id, id, { name: 'Tidy', when: '', steps: '1. Open', private: false });
    expect(kept.private).toBe(true);
  });

  it('when the model fails, the checked steps become the draft, so the work is not lost', async () => {
    const tic = await firstTic();
    writeSteps(tic.id);
    const failing = async () => { throw new Error('model is down'); };
    const made = await draftFromRecording(tic.id, [{ text: 'Open a page' }, { text: 'Click “Save” (button)' }], failing);
    expect(made.draft.steps).toBe('1. Open a page\n2. Click “Save” (button)');
    expect(made.draft.name).toBe('Recorded how-to');
    expect(made.note).toMatch(/steps are kept/);
    expect(made.draft.outside).toBe(true);
  });

  it('when the model answers with nothing usable, the same fallback applies', async () => {
    const tic = await firstTic();
    const { model } = scripted([turn('I cannot help with that.')]);
    const made = await draftFromRecording(tic.id, [{ text: 'Open a page' }], model);
    expect(made.draft.steps).toBe('1. Open a page');
    expect(made.note).toBeTruthy();
  });
});

describe('the chat offers the same Start card; it never starts', () => {
  it('notices when the person asks to be watched, and nothing else', () => {
    for (const yes of ['watch me do this', 'Watch me', 'can you show you how to do this?', 'show Tic how to do it', 'record what I do']) expect(asksToWatch(yes), yes).toBe(true);
    for (const no of ['watch the football', 'show me the invoice', 'how do I record a video']) expect(asksToWatch(no), no).toBe(false);
  });

  it('a message asking to be watched gets Tic\'s offer, with no model run and no browser call', async () => {
    const tic = await firstTic();
    const reply = await performTicAction({ do: 'say', tic: tic.id, text: 'watch me do this' }, 'mac');
    expect(reply).toEqual({ ok: true, queued: false });
    expect(browser.calls).toEqual([]);
    const thread = await readThread(tic.id);
    expect(thread.at(-1)).toMatchObject({ role: 'tic', offer: 'record' });
    expect(thread.at(-2)).toMatchObject({ role: 'you', text: 'watch me do this' });
    expect(recordingOf(tic.id)).toBeNull();
  });
});

describe('line wording', () => {
  it('reads each kind of step as a short line', () => {
    expect(lineOf({ kind: 'page', address: 'https://a.example/x' })).toBe('Open https://a.example/x');
    expect(lineOf({ kind: 'fill', label: 'Client name' })).toBe('Fill in “Client name”');
    expect(lineOf({ kind: 'choose', role: 'checkbox', name: 'Newsletter', choice: 'on' })).toBe('Turn “Newsletter” on');
    expect(lineOf({ kind: 'click', role: 'link', name: '' })).toBe('Click a link');
  });
});
