// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/components/ui/Dialog', () => ({
  Dialog: ({ title, children }: { title: string; children?: React.ReactNode }) => <div role="dialog" aria-label={title}>{children}</div>,
}));

import { Diagrams } from '../DiagramViewer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const zoomed = () => host.querySelector<HTMLElement>('[role="group"] > div')!.style.width;
const press = (name: string) => act(async () => button(name).click());

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(async (path: string) => Response.json(path.includes('?id=')
    ? { svg: '<svg/>', width: 100, height: 200 }
    : { diagrams: [{ id: 'd', name: 'Shop', pages: ['One'], createdAt: 1 }] })));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<Diagrams />));
  await act(async () => [...host.querySelectorAll('button')].find((item) => item.textContent?.includes('Shop'))!.click());
  // Twice as tall as it is wide, in a square box: all of it shows at half size.
  const view = host.querySelector('[role="group"]')!;
  Object.defineProperty(view, 'clientWidth', { value: 100 });
  Object.defineProperty(view, 'clientHeight', { value: 100 });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('stops zooming out once all of the picture shows', async () => {
  await press('Zoom out');
  expect(button('Zoom out').disabled).toBe(false);
  await press('Zoom out');
  expect(zoomed()).toBe('50%');
  expect(button('Zoom out').disabled).toBe(true);
  await press('Zoom in');
  expect(button('Zoom out').disabled).toBe(false);
});

it('pinches from the zoom it is at', async () => {
  await press('Zoom in');
  const view = host.querySelector('[role="group"]')!;
  const touch = (type: string, apart: number) => act(async () => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, 'touches', { value: [{ clientX: 0, clientY: 0 }, { clientX: apart, clientY: 0 }] });
    view.dispatchEvent(event);
  });
  await touch('touchstart', 50);
  await touch('touchmove', 100);
  expect(zoomed()).toBe('300%');
});
