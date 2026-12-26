import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentTurn, dropSource, personInput, personWasHere, pickSource, sayDoing, screenEnded, screenState, setMode, showSource, watchScreen, type Source } from '../hub';
import { clearRunAbort, registerRunAbort } from '@/lib/code-space/runtime/runAbortRegistry';
import { ScreenAct } from '../act';
import { screenStream } from '../stream';
import type { Frame, PersonInput, ScreenMessage } from '../types';

const RUN = 'run-1';
const frame = (data: string): Frame => ({ data, width: 100, height: 50 });
function source(id = 'chrome:1', over: Partial<Source> = {}) {
  const seen = { frames: null as null | ((frame: Frame) => void), stopped: 0, started: 0, inputs: [] as PersonInput[] };
  const made: Source = {
    id, kind: 'browser', where: 'Google Chrome', title: 'Page', url: 'https://a.example/', usable: true, revealable: true,
    watch: async (onFrame) => { seen.started += 1; seen.frames = onFrame; return () => { seen.stopped += 1; }; },
    input: async (input) => { seen.inputs.push(input); }, ...over,
  };
  return { made, seen };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
afterEach(() => { screenEnded(RUN); vi.useRealTimers(); });

describe('the live view', () => {
  it('asks for pictures only while somebody watches', async () => {
    const { made, seen } = source();
    expect(showSource(RUN, made)).toBe(true);
    expect(showSource(RUN, made)).toBe(false);
    expect(seen.started).toBe(0);
    const got: ScreenMessage[] = [];
    const leave = watchScreen(RUN, (message) => got.push(message));
    await settle();
    seen.frames!(frame('one'));
    expect(got.filter((message) => message.type === 'frame')).toHaveLength(1);
    leave();
    await settle();
    expect(seen.stopped).toBe(1);
    seen.frames!(frame('late'));
    expect(got.filter((message) => message.type === 'frame')).toHaveLength(1);
  });

  it('gives a second viewer the last picture at once, since a still page sends no new one', async () => {
    const { made, seen } = source();
    showSource(RUN, made);
    watchScreen(RUN, () => undefined);
    await settle();
    seen.frames!(frame('still'));
    const got: ScreenMessage[] = [];
    watchScreen(RUN, (message) => got.push(message));
    expect(got.at(-1)).toMatchObject({ type: 'frame', frame: { data: 'still' } });
    expect(seen.started).toBe(1);
  });

  it('follows the agent to the next page, but never while the person has this one', async () => {
    showSource(RUN, source('chrome:1').made);
    showSource(RUN, source('chrome:2').made);
    expect(screenState(RUN).current).toBe('chrome:2');
    setMode(RUN, 'person');
    showSource(RUN, source('chrome:3').made);
    expect(screenState(RUN).current).toBe('chrome:2');
    expect(pickSource(RUN, 'chrome:9')).toBe(false);
    dropSource(RUN, 'chrome:2');
    expect(screenState(RUN)).toMatchObject({ current: 'chrome:3', mode: 'agent' });
  });

  it('takes the person\'s input only once they have the page', async () => {
    const { made, seen } = source();
    showSource(RUN, made);
    expect(await personInput(RUN, { kind: 'text', text: 'x' })).toMatch(/Take over/);
    setMode(RUN, 'together');
    expect(await personInput(RUN, { kind: 'text', text: 'x' })).toBeNull();
    expect(seen.inputs).toHaveLength(1);
    expect(await personInput('nobody', { kind: 'text', text: 'x' })).toMatch(/Nothing is on screen/);
  });
});

describe('what can go wrong on the way', () => {
  it('never lets a late stop end the next start of the same page', async () => {
    const order: string[] = [];
    const slow = (what: string) => new Promise<void>((resolve) => setTimeout(() => { order.push(what); resolve(); }, 5));
    showSource(RUN, source('chrome:1', { watch: async () => { await slow('on'); return () => slow('off'); } }).made);
    watchScreen(RUN, () => undefined)();
    watchScreen(RUN, () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(order.at(-1)).toBe('on');
  });

  it('asks again once the browser has taken the page back', async () => {
    let gone = () => undefined as void;
    let started = 0;
    const { made } = source('chrome:1', { watch: async (_frame, onGone) => { started += 1; gone = onGone; return () => undefined; } });
    showSource(RUN, made);
    watchScreen(RUN, () => undefined);
    await settle();
    showSource(RUN, made);
    expect(started).toBe(1);
    gone();
    showSource(RUN, made);
    await settle();
    expect(started).toBe(2);
  });

  it('lets go of a held button before the agent goes on', async () => {
    const { made, seen } = source();
    showSource(RUN, made);
    setMode(RUN, 'person');
    await personInput(RUN, { kind: 'down', x: 3, y: 4, button: 'right' });
    let releasedFirst: boolean | null = null;
    const turn = agentTurn(RUN).then(() => { releasedFirst = seen.inputs.at(-1)?.kind === 'up'; });
    setMode(RUN, 'agent');
    await turn;
    expect(releasedFirst).toBe(true);
    expect(seen.inputs.at(-1)).toEqual({ kind: 'up', x: 3, y: 4, button: 'right' });
  });

  it('ends the wait when the run is stopped, also where no signal was passed', async () => {
    const abort = registerRunAbort(RUN);
    showSource(RUN, source().made);
    setMode(RUN, 'person');
    const turn = agentTurn(RUN);
    abort.abort();
    await expect(turn).rejects.toMatchObject({ name: 'AbortError' });
    clearRunAbort(RUN);
  });
});

describe('whose turn it is', () => {
  it('holds the agent until the page is handed back, and tells it once, without what was typed', async () => {
    showSource(RUN, source().made);
    setMode(RUN, 'person');
    let went = false;
    const turn = agentTurn(RUN).then(() => { went = true; });
    await personInput(RUN, { kind: 'text', text: 'hunter2' });
    await settle();
    expect(went).toBe(false);
    expect(screenState(RUN).waiting).toBe(true);
    expect(JSON.stringify(screenState(RUN))).not.toContain('hunter2');
    expect(personWasHere(RUN)).toBe(false);
    setMode(RUN, 'agent');
    await turn;
    expect(screenState(RUN).waiting).toBe(false);
    expect(personWasHere(RUN)).toBe(true);
    expect(personWasHere(RUN)).toBe(false);
  });

  it('lets a stopped run go while it waits', async () => {
    showSource(RUN, source().made);
    setMode(RUN, 'person');
    const stop = new AbortController();
    const turn = agentTurn(RUN, stop.signal);
    stop.abort();
    await expect(turn).rejects.toMatchObject({ name: 'AbortError' });
    expect(screenState(RUN).waiting).toBe(false);
  });

  it('never keeps the agent waiting for a person who has gone', async () => {
    vi.useFakeTimers();
    showSource(RUN, source().made);
    const leave = watchScreen(RUN, () => undefined);
    setMode(RUN, 'person');
    const turn = agentTurn(RUN);
    leave();
    await vi.advanceTimersByTimeAsync(61_000);
    await turn;
    expect(screenState(RUN).mode).toBe('agent');
  });

  it('keeps the page theirs through a reload', async () => {
    vi.useFakeTimers();
    showSource(RUN, source().made);
    const leave = watchScreen(RUN, () => undefined);
    setMode(RUN, 'person');
    leave();
    await vi.advanceTimersByTimeAsync(5_000);
    watchScreen(RUN, () => undefined);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(screenState(RUN).mode).toBe('person');
  });

  it('with both at work, waits for a pause in what the person does, but not for ever', async () => {
    vi.useFakeTimers();
    showSource(RUN, source().made);
    setMode(RUN, 'together');
    await personInput(RUN, { kind: 'down', x: 1, y: 1 });
    let went = false;
    void agentTurn(RUN).then(() => { went = true; });
    await vi.advanceTimersByTimeAsync(900);
    expect(went).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(went).toBe(true);
    went = false;
    await personInput(RUN, { kind: 'down', x: 1, y: 1 });
    void agentTurn(RUN).then(() => { went = true; });
    for (let i = 0; i < 24; i += 1) { await personInput(RUN, { kind: 'text', text: 'a' }); await vi.advanceTimersByTimeAsync(500); }
    expect(went).toBe(true);
  });
});

describe('the stream', () => {
  it('sends states and pictures, and ends with the run', async () => {
    const { made, seen } = source();
    showSource(RUN, made);
    const stop = new AbortController();
    const reader = screenStream(RUN, stop.signal).body!.pipeThrough(new TextDecoderStream()).getReader();
    await settle();
    seen.frames!(frame('pic'));
    sayDoing(RUN, { words: 'Click "Buy"', x: 5, y: 5 });
    let text = '';
    while (!text.includes('Click')) text += (await reader.read()).value ?? '';
    expect(text).toContain('"data":"pic"');
    stop.abort();
    await settle();
    expect(seen.stopped).toBe(1);
  });

  it('refuses what is not an act on the screen', () => {
    expect(ScreenAct.safeParse({ do: 'input', inputs: [{ kind: 'eval', text: 'x' }] }).success).toBe(false);
    expect(ScreenAct.safeParse({ do: 'input', inputs: [{ kind: 'move', x: Infinity, y: 0 }] }).success).toBe(false);
    expect(ScreenAct.safeParse({ do: 'input', inputs: [{ kind: 'down', x: 1, y: 2, count: 2 }] }).success).toBe(true);
  });
});
