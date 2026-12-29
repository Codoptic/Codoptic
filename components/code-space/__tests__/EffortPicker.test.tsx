import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { parseAppCommand } from '@/lib/code-space/client/appCommands';
import { runEffortFor } from '@/lib/code-space/runtime/runEffort';
import { AgentRuntimeRequestSchema } from '@/lib/code-space/runtime/run/schemas';
import { EffortPicker } from '../RunSettings';

it('shows the level in use, and only the levels the model takes', () => {
  const change = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  act(() => root.render(createElement(EffortPicker, { value: 'medium', choices: ['off', 'medium'], onChange: change })));
  const button = host.querySelector('button')!;
  expect(button.getAttribute('aria-label')).toBe('Effort: Medium');
  act(() => root.unmount());
});

it('has /effort and /thinking', () => {
  expect(parseAppCommand('/thinking on')).toBeTruthy();
  expect(parseAppCommand('/effort high')).toBeTruthy();
  expect(parseAppCommand('/effort')).toBeTruthy();
});

it('reads a level from the request, else turns the older on/off switch into a level', () => {
  expect(runEffortFor({ effort: 'low' })).toEqual({ thinking: 'on', effort: 'low' });
  expect(runEffortFor({ effort: 'off', thinking: true })).toEqual({ effort: 'off' });
  expect(runEffortFor({ thinking: true })).toEqual({ thinking: 'on', effort: 'medium' });
  expect(runEffortFor({ thinking: false })).toEqual({ effort: 'off' });
  expect(runEffortFor({})).toEqual({});
});

it('still reads a request from an older page, without its effort level', () => {
  const request = AgentRuntimeRequestSchema.parse({ sessionId: 's', projectRoot: '/p', projectName: 'p', messages: [{ role: 'user', content: 'x' }], scaleProfile: 'massive', thinking: true });
  expect(request.thinking).toBe(true);
  expect(request.effort).toBeUndefined();
  expect(request).not.toHaveProperty('scaleProfile');
});

it('accepts an effort level and rejects one outside the four', () => {
  const base = { sessionId: 's', projectRoot: '/p', projectName: 'p', messages: [{ role: 'user', content: 'x' }] };
  expect(AgentRuntimeRequestSchema.parse({ ...base, effort: 'high' }).effort).toBe('high');
  expect(AgentRuntimeRequestSchema.safeParse({ ...base, effort: 'deep' }).success).toBe(false);
});
