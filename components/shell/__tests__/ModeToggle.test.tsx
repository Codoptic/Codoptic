import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { useDiagramStore } from '@/lib/state/store';
import { ModeToggle } from '../ModeToggle';

const at = vi.hoisted(() => ({ path: '/code' }));
vi.mock('next/navigation', () => ({ usePathname: () => at.path, useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('@/components/command-palette/CommandPaletteProvider', () => ({ usePaletteOpener: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => { document.body.innerHTML = ''; });

it('on the Needs you page, lights Needs you and no place', async () => {
  at.path = '/needs-you';
  useDiagramStore.setState({ mode: 'runs' });
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () => root.render(<ModeToggle />));
  expect([...box.querySelectorAll('[aria-current=page]')].map((item) => item.textContent)).toEqual(['Needs you']);
  await act(async () => root.unmount());
});

it.each([['/code', 'Code'], ['/plan', 'Diagrams'], ['/runs', 'Runs'], ['/codesign', 'Codesign'], ['/codesign/abc', 'Codesign']])('lights the place the address %s is in, whatever mode was stored', async (path, label) => {
  at.path = path;
  useDiagramStore.setState({ mode: 'settings' });
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () => root.render(<ModeToggle />));
  expect([...box.querySelectorAll('[aria-current=page]')].map((item) => item.textContent)).toEqual([label]);
  await act(async () => root.unmount());
});
