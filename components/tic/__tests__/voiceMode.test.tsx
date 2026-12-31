// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceMode, type VoiceModeProps } from '../VoiceMode';
import { APPROVAL_LINE, heardWords, initialTurn, speakable, takeSentences, turnReducer, type TurnState } from '../voiceTurn';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ---- the turn logic, as plain data ----

describe('takeSentences', () => {
  it('takes a sentence once a space follows its full stop', () => {
    expect(takeSentences('Sure. ', 0, false)).toEqual({ chunk: 'Sure.', upTo: 5 });
  });

  it('waits while a full stop is the last character, because 3. may become 3.5', () => {
    expect(takeSentences('It costs 3.', 0, false)).toEqual({ chunk: '', upTo: 0 });
    expect(takeSentences('It costs 3.5 dollars', 0, false)).toEqual({ chunk: '', upTo: 0 });
  });

  it('takes every complete sentence in one piece, and leaves the unfinished one', () => {
    expect(takeSentences('One. Two. Thr', 0, false)).toEqual({ chunk: 'One. Two.', upTo: 9 });
  });

  it('takes a line break as the end of a piece', () => {
    expect(takeSentences('First line\nSecond', 0, false)).toEqual({ chunk: 'First line', upTo: 11 });
  });

  it('takes the rest as it is once the reply has ended', () => {
    expect(takeSentences('Sure. Done', 5, true)).toEqual({ chunk: 'Done', upTo: 10 });
  });

  it('reads from where it stopped before', () => {
    expect(takeSentences('Sure. Done. ', 5, false)).toEqual({ chunk: 'Done.', upTo: 11 });
  });
});

describe('speakable and heardWords', () => {
  it('drops code, links and markup from what is read aloud', () => {
    expect(speakable('**Bold** and `code` and [a link](https://x.test)')).toBe('Bold and code and a link');
  });

  it('drops notes a speech model adds for sounds', () => {
    expect(heardWords('[music] remind me at 3pm')).toBe('remind me at 3pm');
    expect(heardWords('  (silence)  ')).toBe('');
    expect(heardWords('[music]')).toBe('');
  });
});

describe('turnReducer', () => {
  const listening = (over: Partial<TurnState> = {}): TurnState => ({ ...initialTurn(), phase: 'listening', ...over });

  it('starts listening, or waits for a tap where sound needs one', () => {
    expect(turnReducer(initialTurn(), { type: 'start', needsTap: false }).phase).toBe('listening');
    const tapFirst = turnReducer(initialTurn(), { type: 'start', needsTap: true });
    expect(tapFirst.phase).toBe('off');
    expect(tapFirst.note).toBe('Tap the face to start.');
  });

  it('ignores a pause when no speech was heard', () => {
    const quiet = listening();
    expect(turnReducer(quiet, { type: 'pause' })).toBe(quiet);
  });

  it('runs a whole turn: speech, pause, words, reply by sentence, then listens again', () => {
    let s = listening();
    s = turnReducer(s, { type: 'speech' });
    s = turnReducer(s, { type: 'pause' });
    expect(s.phase).toBe('thinking');
    s = turnReducer(s, { type: 'heard', words: 'remind me' });
    expect(s).toMatchObject({ turn: 1, sending: true, words: 'remind me' });
    s = turnReducer(s, { type: 'sent', turn: 1, ok: true, baseline: 'r0' });
    expect(s).toMatchObject({ sending: false, awaitingReply: true, baseline: 'r0' });
    s = turnReducer(s, { type: 'live', text: 'Sure. ' });
    expect(s.phase).toBe('speaking');
    expect(s.queue).toEqual(['Sure.']);
    s = turnReducer(s, { type: 'said' });
    expect(s.phase).toBe('thinking');
    s = turnReducer(s, { type: 'reply', id: 'r1', text: 'Sure. Done.' });
    expect(s.queue).toEqual(['Done.']);
    expect(s.phase).toBe('speaking');
    s = turnReducer(s, { type: 'said' });
    expect(s).toMatchObject({ phase: 'listening', awaitingReply: false, gotReply: true, note: null });
  });

  it('ignores a reply that was already there before the words were sent', () => {
    const s = turnReducer(
      { ...listening({ turn: 1, sending: false, awaitingReply: true, baseline: 'r0' }) },
      { type: 'reply', id: 'r0', text: 'Old.' },
    );
    expect(s.awaitingReply).toBe(true);
    expect(s.queue).toEqual([]);
  });

  it('goes back to listening quietly when the sound was not speech: no note, nothing sent', () => {
    const thinking = { ...listening(), phase: 'thinking' as const, heard: false, note: null };
    expect(turnReducer(thinking, { type: 'quiet' })).toMatchObject({ phase: 'listening', sending: false, note: null });
    expect(turnReducer(listening(), { type: 'quiet' })).toMatchObject({ phase: 'listening' });
  });

  it('turns an empty or failed transcription into a short note and listens again', () => {
    const thinking = { ...listening(), phase: 'thinking' as const, heard: false };
    expect(turnReducer(thinking, { type: 'nothing-heard' })).toMatchObject({ phase: 'listening', note: 'No words were heard. Try again.' });
    expect(turnReducer(thinking, { type: 'transcribe-failed', note: 'Try again.' })).toMatchObject({ phase: 'listening', note: 'Try again.' });
  });

  it('shows why the words did not reach Tic, and listens again', () => {
    const sending = { ...listening({ turn: 2, sending: true, words: 'hi' }), phase: 'thinking' as const };
    expect(turnReducer(sending, { type: 'sent', turn: 1, ok: false, baseline: null })).toBe(sending);
    expect(turnReducer(sending, { type: 'sent', turn: 2, ok: false, error: 'Offline.', baseline: null })).toMatchObject({ phase: 'listening', note: 'Offline.' });
  });

  it('ends a turn when Tic goes quiet without answering', () => {
    let s: TurnState = { ...listening(), phase: 'thinking', turn: 1, sending: false, words: 'hi', awaitingReply: true, baseline: null, busySeen: false };
    s = turnReducer(s, { type: 'busy', on: true });
    expect(s.busySeen).toBe(true);
    s = turnReducer(s, { type: 'busy', on: false });
    expect(s).toMatchObject({ phase: 'listening', awaitingReply: false, note: 'Tic did not answer. Say it again.' });
  });

  it('does not end a turn that Tic has not started yet', () => {
    const s: TurnState = { ...listening(), phase: 'thinking', turn: 1, awaitingReply: true, baseline: null, busySeen: false };
    expect(turnReducer(s, { type: 'busy', on: false })).toBe(s);
  });

  it('stop silences the rest of this reply, and the turn still ends when it has finished', () => {
    let s: TurnState = { ...listening(), phase: 'speaking', turn: 1, awaitingReply: true, baseline: null, queue: ['One.', 'Two.'], readChars: 0 };
    s = turnReducer(s, { type: 'stop' });
    expect(s).toMatchObject({ queue: [], silenced: true, phase: 'thinking' });
    s = turnReducer(s, { type: 'live', text: 'One. Two. Three. ' });
    expect(s.queue).toEqual([]);
    expect(s.readChars).toBe(16);
    s = turnReducer(s, { type: 'reply', id: 'r1', text: 'One. Two. Three. Done.' });
    expect(s).toMatchObject({ phase: 'listening', awaitingReply: false, gotReply: true });
  });

  it('keeps approvals silent: the approval line is read, and reply text waits', () => {
    let s: TurnState = { ...listening(), phase: 'thinking', turn: 1, awaitingReply: true, baseline: null };
    s = turnReducer(s, { type: 'waiting', on: true });
    expect(s).toMatchObject({ phase: 'waiting', queue: [APPROVAL_LINE] });
    s = turnReducer(s, { type: 'live', text: 'Shall I go on? ' });
    expect(s.queue).toEqual([APPROVAL_LINE]);
    s = turnReducer(s, { type: 'said' });
    expect(s.phase).toBe('waiting');
    s = turnReducer(s, { type: 'waiting', on: false });
    expect(s.phase).toBe('thinking');
    s = turnReducer(s, { type: 'reply', id: 'r1', text: 'Done.' });
    expect(s.phase).toBe('listening');
  });

  it('goes back to listening after an approval when no turn is waiting', () => {
    const s = turnReducer({ ...listening(), phase: 'waiting', queue: [APPROVAL_LINE] }, { type: 'waiting', on: false });
    expect(s).toMatchObject({ phase: 'listening', queue: [] });
  });

  it('mute drops speech heard so far and ignores speech while muted', () => {
    const heard = turnReducer(listening(), { type: 'speech' });
    const muted = turnReducer(heard, { type: 'mute', on: true });
    expect(muted).toMatchObject({ muted: true, heard: false });
    expect(turnReducer(muted, { type: 'speech' })).toBe(muted);
  });

  it('resumes after a tap: reads what is queued, waits for Tic, or listens', () => {
    const paused = { ...listening(), phase: 'off' as const };
    expect(turnReducer({ ...paused, queue: ['Hi.'] }, { type: 'tap' }).phase).toBe('speaking');
    expect(turnReducer({ ...paused, sending: true, turn: 1, words: 'hi' }, { type: 'tap' }).phase).toBe('thinking');
    expect(turnReducer({ ...paused, awaitingReply: true, baseline: null, turn: 1 }, { type: 'tap' }).phase).toBe('thinking');
    expect(turnReducer(paused, { type: 'tap' }).phase).toBe('listening');
  });

  it('pauses when the page is hidden, and when sound needs a tap', () => {
    expect(turnReducer(listening(), { type: 'hide' })).toMatchObject({ phase: 'off', note: expect.stringContaining('background') });
    expect(turnReducer(listening(), { type: 'blocked', note: 'Tap the face to hear Tic.' })).toMatchObject({ phase: 'off', note: 'Tap the face to hear Tic.' });
    expect(turnReducer(listening(), { type: 'mic-failed', note: 'Blocked.' })).toMatchObject({ phase: 'off', note: 'Blocked.' });
  });
});

// ---- the component, with fakes for the microphone, recorder, level meter and speech ----

let level = 0;
let tracks: { stop: ReturnType<typeof vi.fn> }[] = [];
/** Set before a render to make the next microphone request refused. */
let micRefusal: Error | null = null;
const getUserMedia = vi.fn(async () => {
  if (micRefusal) throw micRefusal;
  const track = { stop: vi.fn() };
  tracks.push(track);
  return { getTracks: () => [track] };
});

class FakeRecorder {
  static isTypeSupported() {
    return true;
  }
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = 'recording';
  }
  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['voice']) });
    this.onstop?.();
  }
}

class FakeAudioContext {
  state = 'running';
  createMediaStreamSource() {
    return { connect() {} };
  }
  createAnalyser() {
    return {
      fftSize: 0,
      getFloatTimeDomainData(wave: Float32Array) {
        wave.fill(level);
      },
    };
  }
  close() {
    return Promise.resolve();
  }
  resume() {
    return Promise.resolve();
  }
}

class FakeUtterance {
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

const speech = {
  spoken: [] as FakeUtterance[],
  cancels: 0,
  silent: false,
  speak(utterance: FakeUtterance) {
    this.spoken.push(utterance);
    if (!this.silent) utterance.onstart?.();
  },
  cancel() {
    this.cancels += 1;
  },
};
const said = () => speech.spoken.map((utterance) => utterance.text);

const transcribe = vi.fn(async (): Promise<{ ok: boolean; text?: string; error?: string }> => ({ ok: true, text: 'remind me at 3pm' }));
const say = vi.fn(async () => ({ ok: true }));
const onClose = vi.fn();

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let props: VoiceModeProps;

function render(over: Partial<VoiceModeProps> = {}) {
  props = { transcribe, say, liveText: null, reply: null, busy: false, waiting: false, colour: '#3366ff', look: 'tick', onClose, ...over };
  return act(async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    root.render(<VoiceMode {...props} />);
  }).then(settle);
}

function update(over: Partial<VoiceModeProps>) {
  props = { ...props, ...over };
  return act(async () => {
    root?.render(<VoiceMode {...props} />);
  }).then(settle);
}

/** Settles until the screen shows what a test waits for, or gives up after a bounded number of steps. */
async function waitFor(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await settle();
}

async function settle() {
  // Each step also runs due fake timers, so React's scheduled work (which uses timers) is flushed too.
  for (let i = 0; i < 30; i++) {
    await act(async () => {
      vi.advanceTimersByTime(0);
      await Promise.resolve();
    });
  }
}

/** Lets the microphone finish opening (it awaits the browser), then moves the clock on. */
async function time(ms: number) {
  await settle();
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await settle();
}

const status = () => container?.querySelector('[role="status"]')?.textContent ?? '';
const note = () => container?.querySelector('.text-warn')?.textContent ?? '';
const button = (label: string) => Array.from(container?.querySelectorAll('button') ?? []).find((b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label);
const face = (label: string) => container?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
async function click(element: HTMLElement | null | undefined) {
  if (!element) throw new Error('button not found');
  await act(async () => element.click());
  await settle();
}
async function finishLast() {
  await act(async () => speech.spoken.at(-1)?.onend?.());
  await settle();
}

/** One spoken turn: the person says something, pauses, and Tic takes the words. */
async function sayTurn() {
  level = 0.2;
  await time(100);
  level = 0;
  await time(1400);
}

beforeEach(() => {
  vi.useFakeTimers();
  level = 0;
  tracks = [];
  speech.spoken = [];
  speech.cancels = 0;
  speech.silent = false;
  getUserMedia.mockClear();
  micRefusal = null;
  transcribe.mockClear();
  say.mockClear();
  onClose.mockClear();
  transcribe.mockImplementation(async () => ({ ok: true, text: 'remind me at 3pm' }));
  say.mockImplementation(async () => ({ ok: true }));
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  vi.stubGlobal('speechSynthesis', speech);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (navigator as { userAgent?: string }).userAgent;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});

describe('VoiceMode: Tic heard through the loudspeakers', () => {
  async function reading() {
    await render();
    await sayTurn();
    await update({ liveText: 'You have two open tasks today. ' });
    expect(status()).toBe('Speaking');
  }

  it('is not stopped by its own voice at the level it had from the start', async () => {
    level = 0;
    await reading();
    level = 0.12;
    await time(2500);
    expect(status()).toBe('Speaking');
  });

  it('reads on, with speaking over off, when an interruption turns out to be nobody', async () => {
    await reading();
    await time(900);
    level = 0.3;
    await time(600);
    expect(status()).toBe('Listening');
    level = 0;
    await time(3500);
    expect(status()).toBe('Speaking');
    expect(said()).toEqual(['You have two open tasks today.', 'You have two open tasks today.']);
    expect(note()).toContain('may have heard itself');
    expect(button('Speaking over Tic stops it: off')).toBeTruthy();
    expect(say).toHaveBeenCalledTimes(1);
  });

  it('goes on to the next turn when the browser never reports the end of a sentence', async () => {
    await reading();
    await time(20_000);
    expect(status()).toBe('Thinking');
  });
});

describe('VoiceMode', () => {
  it('opens as a dialog that listens, with a labelled close button', async () => {
    await render();
    expect(container?.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Talk to Tic');
    expect(status()).toBe('Listening');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(button('Close')).toBeDefined();
  });

  it('ends a turn after a pause, sends the words, reads the reply by sentence and listens again', async () => {
    await render();
    await sayTurn();
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(say).toHaveBeenCalledWith('remind me at 3pm');
    expect(status()).toBe('Thinking');

    await update({ liveText: 'Sure. ' });
    expect(status()).toBe('Speaking');
    expect(said()).toEqual(['Sure.']);
    // While Tic speaks, a second microphone listens for the person speaking over it (barge-in), so it is opened here.
    expect(getUserMedia).toHaveBeenCalledTimes(2);

    await finishLast();
    expect(status()).toBe('Thinking');
    await update({ reply: { id: 'r1', text: 'Sure. Done.' } });
    expect(said()).toEqual(['Sure.', 'Done.']);
    await finishLast();
    expect(status()).toBe('Listening');
    // Listen, barge-in while each sentence is read, and listen again: four microphones in all.
    expect(getUserMedia).toHaveBeenCalledTimes(4);
  });

  it('does not send a turn with no speech in it', async () => {
    await render();
    await time(2000);
    expect(transcribe).not.toHaveBeenCalled();
    expect(status()).toBe('Listening');
  });

  it('shows a note when no words were heard, and listens again', async () => {
    transcribe.mockImplementationOnce(async () => ({ ok: true, text: '[music]' }));
    await render();
    await sayTurn();
    expect(note()).toBe('No words were heard. Try again.');
    expect(status()).toBe('Listening');
  });

  it('listens again quietly when the server heard only noise: no note and no message', async () => {
    transcribe.mockImplementationOnce(async () => ({ ok: true, text: '' }));
    await render();
    await sayTurn();
    expect(say).not.toHaveBeenCalled();
    expect(note()).toBe('');
    expect(status()).toBe('Listening');
  });

  it('does not send a steady tone, and listens again quietly', async () => {
    await render();
    level = 0.2;
    await time(3000);
    level = 0;
    await time(1400);
    expect(transcribe).not.toHaveBeenCalled();
    expect(say).not.toHaveBeenCalled();
    expect(note()).toBe('');
    expect(status()).toBe('Listening');
  });

  it('sends speech whose loudness rises and falls, even when it is quiet', async () => {
    await render();
    for (const loud of [0.02, 0.05, 0.03, 0.045, 0.02, 0.04, 0.025, 0.05, 0.02, 0.04, 0.03, 0.045, 0.02, 0.04, 0.03, 0.05, 0.02, 0.04, 0.03, 0.045]) {
      level = loud;
      await time(100);
    }
    level = 0;
    await time(1400);
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it('shows a note when transcription fails, and listens again', async () => {
    transcribe.mockImplementationOnce(async () => ({ ok: false }));
    await render();
    await sayTurn();
    expect(note()).toBe('Those words could not be read. Try again.');
    expect(status()).toBe('Listening');
    expect(say).not.toHaveBeenCalled();
  });

  it('shows the speech service\'s own words, with a link to the speech setting', async () => {
    transcribe.mockImplementationOnce(async () => ({ ok: false, error: 'Speech on this Mac is not set up yet.' }));
    await render();
    await sayTurn();
    expect(note()).toBe('Speech on this Mac is not set up yet.');
    expect(container?.querySelector('a[href="/settings#speech"]')?.textContent).toMatch(/speech/i);
    expect(say).not.toHaveBeenCalled();
  });

  it('says that an approval needs a yes on screen, and never listens while it waits', async () => {
    await render();
    await update({ waiting: true });
    expect(status()).toBe('Waiting for you');
    expect(said()).toEqual([APPROVAL_LINE]);
    expect(tracks[0]?.stop).toHaveBeenCalled();
    await finishLast();
    expect(status()).toBe('Waiting for you');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    await update({ waiting: false });
    expect(status()).toBe('Listening');
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('stops speaking with the button and listens again once Tic is done', async () => {
    await render();
    await sayTurn();
    await update({ liveText: 'Sure. ' });
    expect(status()).toBe('Speaking');
    await click(button('Stop speaking'));
    expect(speech.cancels).toBeGreaterThan(0);
    expect(status()).toBe('Thinking');
    await update({ reply: { id: 'r1', text: 'Sure. Done.' } });
    expect(said()).toEqual(['Sure.']);
    expect(status()).toBe('Listening');
  });

  it('stops speaking when the face is tapped', async () => {
    await render();
    await sayTurn();
    await update({ liveText: 'Sure. ' });
    await click(face('Stop speaking'));
    expect(speech.cancels).toBeGreaterThan(0);
    expect(status()).toBe('Thinking');
  });

  it('mute releases the microphone, and unmute opens it again', async () => {
    await render();
    await click(button('Mute mic'));
    expect(status()).toBe('Mic muted');
    expect(tracks[0]?.stop).toHaveBeenCalled();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    await click(button('Unmute mic'));
    expect(status()).toBe('Listening');
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('close releases the microphone, stops speech and calls onClose', async () => {
    await render();
    await click(button('Close'));
    expect(tracks[0]?.stop).toHaveBeenCalled();
    expect(speech.cancels).toBeGreaterThan(0);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape closes the sheet', async () => {
    await render();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('releases the microphone when the page is hidden, and waits for a tap', async () => {
    await render();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(tracks[0]?.stop).toHaveBeenCalled();
    expect(status()).toBe('Paused');
    expect(note()).toContain('background');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
  });

  it('on iOS, waits for a tap before it listens', async () => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone)', configurable: true });
    await render();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(note()).toBe('Tap the face to start.');
    await click(face('Start listening'));
    expect(status()).toBe('Listening');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('when the browser will not start a sentence, asks for a tap and reads it then', async () => {
    speech.silent = true;
    await render();
    await sayTurn();
    await update({ liveText: 'Hello there. ' });
    expect(status()).toBe('Speaking');
    await time(3000);
    expect(note()).toBe('Tap the face to hear Tic.');
    expect(status()).toBe('Paused');
    speech.silent = false;
    await click(face('Start listening'));
    expect(status()).toBe('Speaking');
    expect(said().at(-1)).toBe('Hello there.');
  });

  it('shows the words and reply on screen when there is no speech voice', async () => {
    vi.stubGlobal('speechSynthesis', undefined);
    await render();
    await sayTurn();
    await update({ liveText: 'Sure. ' });
    await time(0);
    expect(note()).toBe('Speech is not available in this browser. The words are on screen.');
    expect(container?.textContent).toContain('You said: remind me at 3pm');
    expect(container?.textContent).toContain('Sure.');
    expect(status()).toBe('Thinking');
  });

  it('says why the microphone cannot be used, and shows nothing was sent', async () => {
    micRefusal = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    await render();
    await waitFor(() => status() === 'Paused');
    expect(status()).toBe('Paused');
    expect(note()).toContain('The microphone is blocked');
    expect(transcribe).not.toHaveBeenCalled();
  });
});
