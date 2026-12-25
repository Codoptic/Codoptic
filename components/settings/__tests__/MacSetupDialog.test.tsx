import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MacSetupDialog } from '../MacSetupDialog';

let root: Root;
let host: HTMLDivElement;
let mac: { supported: boolean; on: boolean; running: boolean; accessibility: boolean; screen: boolean };
let sent: string[];
beforeEach(() => {
  vi.useFakeTimers();
  mac = { supported: true, on: false, running: false, accessibility: false, screen: false };
  sent = [];
  vi.stubGlobal('fetch', async (_url: string, init?: { body?: string }) => {
    const body = init?.body ? (JSON.parse(init.body) as { do: string; what?: string }) : null;
    if (body) sent.push([body.do, body.what].filter(Boolean).join(' '));
    if (body?.do === 'on') Object.assign(mac, { on: true, running: true });
    return Response.json({ ...mac });
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const pass = (ms = 1_600) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const button = (words: string) => [...document.querySelectorAll('button')].find((item) => item.textContent?.includes(words));

it('opens each settings page once by itself, ticks steps off, and lets the second be skipped', async () => {
  const done = vi.fn();
  await act(async () => root.render(<MacSetupDialog onDone={done} onClose={() => undefined} />));
  await pass(0);
  await pass(5_000);
  expect(sent).toEqual(['on', 'allow accessibility']);
  expect(button('Go on without this')).toBeUndefined();
  mac.accessibility = true;
  await pass(3_200);
  expect(sent).toEqual(['on', 'allow accessibility', 'allow screen']);
  expect(button('Go on without this')).toBeDefined();
  mac.screen = true;
  await pass();
  await act(async () => button('Done')!.click());
  expect(done).toHaveBeenCalledTimes(1);
});

it('starts the helper again when macOS quit it', async () => {
  await act(async () => root.render(<MacSetupDialog onDone={() => undefined} onClose={() => undefined} />));
  await pass(0);
  mac.running = false;
  for (let i = 0; i < 3; i += 1) await pass();
  expect(sent.filter((item) => item === 'on').length).toBeGreaterThan(1);
});
