// @vitest-environment happy-dom
/** "Show Tic how" on screen: what it says, start, pick a tab, watch, check the steps, make the how-to, discard. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordDialog } from '../RecordDialog';
import { RecordingBanner } from '../RecordingBanner';
import type { RecordingView } from '@/lib/tic/skillRecording';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const tic = { id: 'tic_a', name: 'Tic' } as never;
const text = () => document.body.textContent ?? '';
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((item) => item.textContent?.trim() === label) as HTMLButtonElement | undefined;
const field = (label: string) => document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | null;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

function renderDialog(options: { recording?: RecordingView | null; act?: (action: unknown) => Promise<unknown>; onDraft?: () => void; onClose?: () => void } = {}) {
  const calls: unknown[] = [];
  const actFn = options.act ?? (async (action: unknown) => { calls.push(action); return { ok: true, recording: null }; });
  const onDraft = options.onDraft ?? vi.fn();
  const onClose = options.onClose ?? vi.fn();
  act(() => { root.render(<RecordDialog tic={tic} recording={options.recording ?? null} act={actFn as never} onDraft={onDraft} onClose={onClose} />); });
  return { calls, onDraft, onClose, actFn };
}

const review = (lines: Array<{ id: string; text: string; varies?: boolean }>, why = 'asked'): RecordingView => ({ state: 'review', why, lines: lines.map((l) => ({ id: l.id, text: l.text, varies: l.varies ?? false })) });

describe('Show Tic how: before it starts', () => {
  it('says what is recorded and what is not, in plain words', () => {
    renderDialog();
    expect(text()).toContain('It keeps the page address without anything after a question mark');
    expect(text()).toContain('It never keeps what you type, passwords, card or one-time codes, hidden fields, page text or pictures.');
    expect(text()).toContain('It stops after 10 minutes, when the tab closes, or when you press Stop.');
    expect(button('Start')).toBeTruthy();
  });

  it('asks which tab when more than one is shared, and starts only the one picked', async () => {
    const replies = [
      { ok: false, error: 'Pick the one tab Tic should watch.', code: 'choose', tabs: [{ tabId: 7, host: 'shop.example.com' }, { tabId: 9, host: 'crm.example.org' }] },
      { ok: true, recording: { state: 'recording', browser: 'Google Chrome', host: 'crm.example.org', startedAt: 1, untilAt: 2, count: 0 } },
    ];
    const seen: unknown[] = [];
    renderDialog({ act: async (action) => { seen.push(action); return replies.shift(); } });
    await act(async () => { button('Start')!.click(); });
    expect(text()).toContain('Which tab should Tic watch?');
    expect(button('Start')!.disabled).toBe(true);
    const crm = Array.from(document.querySelectorAll('input[type="radio"]')).find((input) => input.parentElement?.textContent?.includes('crm.example.org')) as HTMLInputElement;
    await act(async () => { crm.click(); });
    await act(async () => { button('Start')!.click(); });
    expect(seen[1]).toEqual({ do: 'record.start', tic: 'tic_a', tab: 9 });
    expect(text()).toContain('Tic is watching');
  });

  it('when the browser is not connected, says so and points at the connect step', async () => {
    renderDialog({ act: async () => ({ ok: false, error: 'Google Chrome is not connected to Codoptic. The person can connect it in Settings, Browsers.', code: 'notConnected' }) });
    await act(async () => { button('Start')!.click(); });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Settings, Browsers');
    expect(button('Write the steps yourself')).toBeUndefined();
  });

  it('on Safari or the phone, says it cannot record and offers to write the steps instead', async () => {
    const seen: unknown[] = [];
    renderDialog({ act: async (action) => { seen.push(action); return seen.length === 1 ? { ok: false, error: 'Safari cannot record what you do.', code: 'unsupported' } : { ok: true, recording: { state: 'review', why: 'written', lines: [] } }; } });
    await act(async () => { button('Start')!.click(); });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Safari cannot record');
    await act(async () => { button('Write the steps yourself')!.click(); });
    expect(seen[1]).toEqual({ do: 'record.write', tic: 'tic_a' });
    expect(text()).toContain('Check the steps');
  });
});

describe('Show Tic how: while it watches', () => {
  it('shows the tab, the steps so far, and a Stop that always works', async () => {
    const recording: RecordingView = { state: 'recording', browser: 'Google Chrome', host: 'crm.example.org', startedAt: 1, untilAt: Date.UTC(2026, 11, 29, 12, 0), count: 4 };
    const { calls } = renderDialog({ recording, act: async (action) => { calls.push(action); return { ok: true, recording: review([{ id: 'l1', text: 'Open https://crm.example.org/clients' }], 'asked') }; } });
    expect(text()).toContain('crm.example.org in Google Chrome');
    expect(text()).toContain('Steps so far: 4');
    await act(async () => { button('Stop')!.click(); });
    expect(calls).toEqual([{ do: 'record.stop', tic: 'tic_a' }]);
    expect(text()).toContain('You stopped the recording.');
  });

  it('the banner in Tic shows that it is watching, with Stop one press away', async () => {
    const act1 = vi.fn(async () => ({ ok: true }));
    act(() => { root.render(<RecordingBanner tic="tic_a" recording={{ state: 'recording', browser: 'Brave', host: 'shop.example.com', startedAt: 1, untilAt: 2, count: 1 }} act={act1 as never} onCheck={() => undefined} />); });
    expect(text()).toContain('Tic is watching shop.example.com in Brave.');
    await act(async () => { button('Stop')!.click(); });
    expect(act1).toHaveBeenCalledWith({ do: 'record.stop', tic: 'tic_a' });
  });

  it('the banner shows steps that wait to be checked, with Check and Discard', async () => {
    const onCheck = vi.fn();
    const act1 = vi.fn(async () => ({ ok: true, recording: null }));
    act(() => { root.render(<RecordingBanner tic="tic_a" recording={review([])} act={act1 as never} onCheck={onCheck} />); });
    expect(text()).toContain('The steps are waiting to be checked.');
    await act(async () => { button('Check the steps')!.click(); });
    expect(onCheck).toHaveBeenCalled();
    await act(async () => { button('Discard')!.click(); });
    expect(act1).toHaveBeenCalledWith({ do: 'record.cancel', tic: 'tic_a' });
  });
});

describe('Show Tic how: checking the steps', () => {
  const steps = [
    { id: 'l1', text: 'Open https://crm.example.org/clients' },
    { id: 'l2', text: 'Fill in “Client name”' },
    { id: 'l3', text: 'Click “Save” (button)' },
  ];

  it('lets the person change a step, mark a value that changes, remove a line, and make the how-to', async () => {
    const calls: unknown[] = [];
    const onDraft = vi.fn();
    renderDialog({ recording: review(steps), onDraft, act: async (action) => { calls.push(action); return { ok: true, draft: { draft: 'draft_1', name: 'Add a client', when: 'When a client signs up', steps: '1. Open', outside: true, private: true }, note: undefined }; } });
    expect(field('Step 1')!.value).toBe('Open https://crm.example.org/clients');
    await act(async () => {
      const input = field('Step 2')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'Fill in “Client’s name”');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const changes = document.querySelectorAll('input[type="checkbox"]')[1] as HTMLInputElement;
    await act(async () => { changes.click(); });
    await act(async () => { (document.querySelector('button[aria-label="Remove step 3"]') as HTMLButtonElement).click(); });
    expect(field('Step 3')).toBeNull();
    await act(async () => { button('Make the how-to')!.click(); });
    expect(calls).toEqual([{ do: 'record.draft', tic: 'tic_a', lines: [
      { text: 'Open https://crm.example.org/clients', varies: false },
      { text: 'Fill in “Client’s name”', varies: true },
    ] }]);
    expect(onDraft).toHaveBeenCalledWith(expect.objectContaining({ draft: 'draft_1', outside: true, private: true }));
  });

  it('makes the how-to only from lines with words in them, and not with none', async () => {
    renderDialog({ recording: review([{ id: 'l1', text: '   ' }]) });
    expect(button('Make the how-to')!.disabled).toBe(true);
  });

  it('passes on the note when the words could not be written', async () => {
    const onDraft = vi.fn();
    renderDialog({ recording: review(steps), onDraft, act: async () => ({ ok: true, draft: { draft: 'd', name: 'Recorded how-to', when: '', steps: '1. Open', outside: true, private: true }, note: 'Tic could not write the words.' }) });
    await act(async () => { button('Make the how-to')!.click(); });
    expect(onDraft).toHaveBeenCalledWith(expect.objectContaining({ note: 'Tic could not write the words.' }));
  });

  it('says why a recording stopped by itself', () => {
    renderDialog({ recording: review(steps, 'timeout') });
    expect(text()).toContain('It stopped after 10 minutes.');
  });

  it('shows no steps and offers to add one when nothing was caught', () => {
    renderDialog({ recording: review([], 'closed') });
    expect(text()).toContain('There are no steps yet.');
    expect(button('Add a step')).toBeTruthy();
  });

  it('discarding keeps nothing and closes', async () => {
    const { calls, onClose } = renderDialog({ recording: review(steps), act: async (action) => { calls.push(action); return { ok: true, recording: null }; } });
    await act(async () => { button('Discard')!.click(); });
    await flush();
    expect(calls).toEqual([{ do: 'record.cancel', tic: 'tic_a' }]);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('Keep: whether a recorded how-to holds private details', () => {
  it('is on by default, says what it changes, and its choice goes with Keep', async () => {
    const { SkillForm } = await import('../SkillForm');
    const onSave = vi.fn(async () => null);
    act(() => { root.render(<SkillForm title="Keep this how-to?" description="" initial={{ name: 'Add a client', when: '', steps: '1. Open' }} outside private={true} choosePrivate onSave={onSave} onClose={() => undefined} />); });
    const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((input) => input.parentElement?.textContent?.includes('Holds private details')) as HTMLInputElement;
    expect(box).toBeTruthy();
    expect(box.checked).toBe(true);
    expect(text()).toContain('On: only the model on this Mac reads this how-to.');
    await act(async () => { box.click(); });
    expect(text()).toContain('Off: any model you have set up reads it.');
    await act(async () => { button('Keep')!.click(); });
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Add a client', private: false }));
  });

  it('is not offered for a draft from a reply, whose flag stays as it was', async () => {
    const { SkillForm } = await import('../SkillForm');
    act(() => { root.render(<SkillForm title="Keep this how-to?" description="" initial={{ name: 'Tidy', when: '', steps: '1. Open' }} outside={false} private={true} onSave={async () => null} onClose={() => undefined} />); });
    expect(text()).not.toContain('Holds private details');
  });
});

describe('the chat offer card', () => {
  it('shows an offer in the conversation, and its button opens the same Start step', async () => {
    const { ThreadItems } = await import('../Thread');
    const onStartRecording = vi.fn();
    const now = Date.parse('2026-12-28T10:00:00');
    act(() => { root.render(<ol><ThreadItems entries={[{ id: 'e1', at: now, role: 'tic', text: 'I can watch you do it once.', offer: 'record' } as never]} now={now} name="Tic" onStartRecording={onStartRecording} /></ol>); });
    const start = Array.from(document.querySelectorAll('button')).find((item) => item.textContent?.includes('Show Tic how')) as HTMLButtonElement;
    expect(start).toBeTruthy();
    await act(async () => { start.click(); });
    expect(onStartRecording).toHaveBeenCalled();
  });
});
