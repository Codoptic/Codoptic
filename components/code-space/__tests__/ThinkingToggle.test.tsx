import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { parseAppCommand } from '@/lib/code-space/client/appCommands';
import { AgentRuntimeRequestSchema } from '@/lib/code-space/runtime/run/schemas';
import { ThinkingToggle } from '../RunSettings';

it('is one switch that says whether it is on', () => {
  const change = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  act(() => root.render(createElement(ThinkingToggle, { value: false, onChange: change })));
  const button = host.querySelector('button')!;
  expect([button.getAttribute('aria-label'), button.getAttribute('aria-pressed')]).toEqual(['Thinking', 'false']);
  act(() => button.click());
  expect(change).toHaveBeenCalledWith(true);
  act(() => root.unmount());
});

it('has /thinking, and no /effort', () => {
  expect(parseAppCommand('/thinking on')).toBeTruthy();
  expect(parseAppCommand('/effort deep')).toBeFalsy();
});

it('still reads a request from an older page, without its effort level', () => {
  const request = AgentRuntimeRequestSchema.parse({ sessionId: 's', projectRoot: '/p', projectName: 'p', messages: [{ role: 'user', content: 'x' }], scaleProfile: 'massive', thinking: true });
  expect(request.thinking).toBe(true);
  expect(request).not.toHaveProperty('scaleProfile');
});
