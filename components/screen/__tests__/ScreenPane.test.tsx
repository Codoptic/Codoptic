import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenMessage, ScreenState } from '@/lib/live-view/types';
import { ScreenPane } from '../ScreenPane';

class Line { static all: Line[] = []; onmessage: ((event: { data: string }) => void) | null = null; onopen: ((event: Event) => void) | null = null; onerror: ((event: Event) => void) | null = null; readyState = 0; closed = false; constructor(readonly url: string) { Line.all.push(this); } close() { this.closed = true; } }
let box: HTMLDivElement;
let root: Root;
const posts: Array<Record<string, unknown>> = [];
const state = (over: Partial<ScreenState> = {}): ScreenState => ({ sources: [{ id: 'chrome:1', kind: 'browser', where: 'Google Chrome', title: 'Shop', url: 'https://shop.example/', usable: true, revealable: true }], current: 'chrome:1', mode: 'agent', doing: null, waiting: false, ...over });
const tell = (message: ScreenMessage) => act(() => Line.all.at(-1)!.onmessage!({ data: JSON.stringify(message) }));
const frame = (data = 'AAAA') => tell({ type: 'frame', source: 'chrome:1', frame: { data, width: 1000, height: 500 } });
const button = (name: string) => [...box.querySelectorAll('button')].find((item) => (item.getAttribute('aria-label') ?? item.textContent ?? '').includes(name))!;
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(100); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('EventSource', Line);
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => { posts.push(JSON.parse(init.body) as Record<string, unknown>); return new Response('{"ok":true}'); }));
  Line.all = [];
  posts.length = 0;
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
  act(() => root.render(<ScreenPane address="/screen" />));
});
afterEach(() => { act(() => root.unmount()); box.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('ScreenPane', () => {
  it('draws the first picture, which comes before there is anywhere to draw it', () => {
    tell({ type: 'state', state: state() });
    frame('Rmlyc3Q=');
    expect(box.querySelector('img')!.getAttribute('src')).toBe('data:image/jpeg;base64,Rmlyc3Q=');
    frame('TmV4dA==');
    expect(box.querySelector('img')!.getAttribute('src')).toContain('TmV4dA==');
  });

  it('shows the agent pointer where it acts, and leaves it there while the agent reads', () => {
    tell({ type: 'state', state: state({ doing: { words: 'Click "Buy"', x: 500, y: 100, press: true } }) });
    frame();
    const pointer = () => [...box.querySelectorAll<HTMLElement>('[aria-hidden]')].find((item) => item.style.left);
    expect(pointer()!.style.left).toBe('50%');
    expect(pointer()!.style.top).toBe('20%');
    expect(box.textContent).toContain('Click "Buy"');
    tell({ type: 'state', state: state({ doing: { words: 'Read the page' } }) });
    expect(pointer()!.style.left).toBe('50%');
  });

  it('sends nothing until the person takes over, then clicks where they pointed', async () => {
    tell({ type: 'state', state: state() });
    frame();
    const picture = box.querySelector('img')!.parentElement!;
    picture.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
    picture.setPointerCapture = () => undefined;
    const click = () => act(() => { for (const type of ['pointerdown', 'pointerup']) picture.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: 50, clientY: 50, button: 0, pointerType: 'mouse' })); });
    click();
    await flush();
    expect(posts).toEqual([]);
    act(() => button('Take over').click());
    await flush();
    expect(posts).toEqual([{ do: 'mode', mode: 'person' }]);
    tell({ type: 'state', state: state({ mode: 'person' }) });
    click();
    await flush();
    expect(posts.at(-1)).toMatchObject({ do: 'input', inputs: [{ kind: 'down', x: 250, y: 250, count: 1 }, { kind: 'up', x: 250, y: 250 }] });
  });

  it('scrolls the page with the wheel only once the person has taken over', async () => {
    tell({ type: 'state', state: state() });
    frame();
    const picture = box.querySelector('img')!.parentElement!;
    picture.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
    const scroll = () => act(() => { picture.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 50, clientY: 50, deltaY: 40 })); });
    scroll();
    await flush();
    expect(posts).toEqual([]);
    tell({ type: 'state', state: state({ mode: 'person' }) });
    scroll();
    await flush();
    expect(posts.at(-1)).toMatchObject({ do: 'input', inputs: [{ kind: 'wheel', dx: 0, dy: 40 }] });
  });

  it('types through a field that forgets, and Escape twice hands back', async () => {
    tell({ type: 'state', state: state({ mode: 'person', waiting: true }) });
    frame();
    expect(box.textContent).toContain('waiting for you');
    const field = box.querySelector('textarea')!;
    act(() => { field.value = 'héllo'; field.dispatchEvent(new InputEvent('input', { bubbles: true })); });
    act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await flush();
    expect(field.value).toBe('');
    expect(posts.at(-1)).toEqual({ do: 'input', inputs: [{ kind: 'text', text: 'héllo' }, { kind: 'key', key: 'Enter' }] });
    act(() => { for (let i = 0; i < 2; i += 1) field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await flush();
    expect(posts).toContainEqual({ do: 'mode', mode: 'agent' });
  });

  it('drops the last page\'s picture when another is shown, so a click cannot go by the wrong size', () => {
    const two = state({ sources: [...state().sources, { ...state().sources[0]!, id: 'chrome:2' }], current: 'chrome:2' });
    tell({ type: 'state', state: state() });
    frame();
    tell({ type: 'state', state: two });
    expect(box.querySelector('img')).toBeNull();
    frame('TGF0ZQ==');
    expect(box.querySelector('img')).toBeNull();
    tell({ type: 'frame', source: 'chrome:2', frame: { data: 'TmV3', width: 400, height: 800 } });
    expect(box.querySelector('img')!.getAttribute('src')).toContain('TmV3');
  });

  it('offers no controls for what can only be watched, and says why there is no picture', () => {
    tell({ type: 'state', state: state({ sources: [{ id: 's', kind: 'browser', where: 'Safari', title: '', url: '', usable: false, revealable: false, note: 'Safari gives no picture.' }], current: 's' }) });
    expect(box.textContent).toContain('Safari gives no picture.');
    expect(button('Take over')).toBeUndefined();
  });

  it('keeps the last picture when the run ends, and closes its line', () => {
    tell({ type: 'state', state: state() });
    frame();
    tell({ type: 'ended' });
    expect(box.querySelector('img')).not.toBeNull();
    expect(box.textContent).toContain('The run is over');
    expect(Line.all.at(-1)!.closed).toBe(true);
  });

  it('says the live screen has stopped when the line stays down, and Try again opens it again', () => {
    tell({ type: 'state', state: state() });
    frame();
    const before = Line.all.length;
    act(() => Line.all.at(-1)!.onerror!(new Event('error')));
    expect(box.querySelector('[role="alert"]')).toBeNull();
    // The browser tries again every few seconds, and says so each time.
    for (let tries = 0; tries < 3; tries++) act(() => { vi.advanceTimersByTime(3_000); Line.all.at(-1)!.onerror!(new Event('error')); });
    expect(box.querySelector('[role="alert"]')?.textContent).toContain('The live screen has stopped.');
    act(() => button('Try again').click());
    expect(Line.all.length).toBeGreaterThan(before);
    act(() => Line.all.at(-1)!.onopen!(new Event('open')));
    expect(box.querySelector('[role="alert"]')).toBeNull();
  });
});
