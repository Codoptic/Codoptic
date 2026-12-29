// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));
vi.mock('@/components/runs/StartForms', () => ({ useModelSettings: () => ({ chosen: '', target: () => ({}) }) }));
vi.mock('../ResearchList', () => ({ ResearchList: () => null }));

import { ResearchPanel } from '../ResearchPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ reports: [{ status: 'running', stage: 'plan_ready' }] })));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('tells the latest listener how many reports wait for the person', async () => {
  const first = vi.fn();
  const second = vi.fn();
  await act(async () => root.render(<ResearchPanel onAttention={first} />));
  expect(first).toHaveBeenLastCalledWith(1);
  await act(async () => root.render(<ResearchPanel onAttention={second} />));
  first.mockClear();
  await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
  expect(second).toHaveBeenLastCalledWith(1);
  expect(first).not.toHaveBeenCalled();
});
