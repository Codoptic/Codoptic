import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CodesignHome } from './CodesignHome';

vi.mock('next/navigation', () => ({ usePathname: () => '/codesign', useRouter: () => ({ push: vi.fn() }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('shows the Design heading and an empty state with one way to start', async () => {
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () => root.render(<CodesignHome />));
  expect(box.querySelector('h1')?.textContent).toBe('Design');
  expect(box.textContent).toContain('No designs yet');
  expect(box.querySelector('button')?.textContent).toContain('New design');
  await act(async () => root.unmount());
});
