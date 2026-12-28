// @vitest-environment happy-dom
/** Attack pass on hands-free voice: the turn reducer and the component, with fake microphone and speech. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceMode, type VoiceModeProps } from '../VoiceMode';
import { initialTurn, turnReducer, type TurnEvent, type TurnState } from '../voiceTurn';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('turnReducer: which reply is the answer to a spoken message', () => {
  it('passes over an earlier message’s reply and reads the answer to what was said', () => {
    let s: TurnState = { ...initialTurn(), phase: 'listening' };
    const spoken: string[] = [];
    const dispatch = (event: TurnEvent) => {
      // VoiceMode reads queue[0] when a sentence ends, then reports 'said'.
      if (event.type === 'said' && s.queue[0] !== undefined) spoken.push(s.queue[0]);
      s = turnReducer(s, event);
    };
    dispatch({ type: 'speech' });
    dispatch({ type: 'pause' });
    dispatch({ type: 'heard', words: 'what time is it' });
    // Tic is still busy with an earlier message, so the spoken words are queued behind it.
    dispatch({ type: 'busy', on: true });
    dispatch({ type: 'sent', turn: 1, ok: true, baseline: 'r-before' });
    // The earlier message's reply finishes first.
    dispatch({ type: 'reply', id: 'r-earlier', text: 'Your invoice is paid.', asked: 'is my invoice paid' });
    dispatch({ type: 'said' });
    dispatch({ type: 'busy', on: false, asked: 'is my invoice paid' });
    // The reply to the spoken words arrives after the turn has already returned to listening.
    dispatch({ type: 'reply', id: 'r-voice', text: 'It is three o clock.', asked: 'what time is it' });
    dispatch({ type: 'said' });

    expect(spoken).toEqual(['It is three o clock.']);
  });
});

// ---- the component, with fakes for the microphone, recorder, level meter and speech ----

let level = 0;
let tracks: { stop: ReturnType<typeof vi.fn> }[] = [];
const getUserMedia = vi.fn(async () => {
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
  speak(utterance: FakeUtterance) {
    this.spoken.push(utterance);
    utterance.onstart?.();
  },
  cancel() {},
};

const transcribe = vi.fn(async () => ({ ok: true, text: 'remind me at 3pm' }));
const say = vi.fn<(text: string) => Promise<{ ok: boolean; error?: string }>>();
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

async function settle() {
  for (let i = 0; i < 30; i++) {
    await act(async () => {
      vi.advanceTimersByTime(0);
      await Promise.resolve();
    });
  }
}

async function time(ms: number) {
  await settle();
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await settle();
}

const face = (label: string) => container?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
async function click(element: HTMLElement | null | undefined) {
  if (!element) throw new Error('button not found');
  await act(async () => element.click());
  await settle();
}

/** One spoken turn: the person says something, pauses, and the words go to Tic. */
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
  transcribe.mockClear();
  say.mockReset();
  say.mockImplementation(async () => ({ ok: true }));
  onClose.mockClear();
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
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});

describe('VoiceMode: the words go to Tic once', () => {
  it('does not send the same words again when the page is hidden and shown before Tic has answered the first send', async () => {
    let answer!: (value: { ok: boolean }) => void;
    say.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await render();
    await sayTurn();
    expect(say).toHaveBeenCalledTimes(1);

    // The page goes to the background while the first request is still on its way, then comes back.
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    await click(face('Start listening'));

    expect(say).toHaveBeenCalledTimes(1);
    answer({ ok: true });
    await settle();
  });
});
