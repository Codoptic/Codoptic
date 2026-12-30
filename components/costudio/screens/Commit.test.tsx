import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CommitText } from './Commit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('keeps its own width and height rules when a caller adds a class', async () => {
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () => root.render(<CommitText label="Film title" value="Rain" onCommit={vi.fn()} className="text-sm font-semibold" />));
  const input = box.querySelector('input')!;
  expect(input.className).toContain('w-full');
  expect(input.className).toContain('font-semibold');
  root.unmount();
  box.remove();
});
