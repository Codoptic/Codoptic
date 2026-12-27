import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentView } from '@/lib/agents/outside/overview';
import { AgentPicker } from '../AgentPicker';
import { AgentModelPicker } from '../AgentModelPicker';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function mount(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(element);
  });
  return container;
}

const ready = (id: AgentView['id'], extra: Partial<AgentView> = {}): AgentView => ({
  id,
  name: id,
  installed: true,
  signedIn: true,
  models: [],
  ...extra,
});

const ALL_READY: AgentView[] = [ready('claude-code'), ready('codex'), ready('antigravity'), ready('opencode')];

function picker(overrides: Partial<React.ComponentProps<typeof AgentPicker>> = {}) {
  const props = {
    agent: undefined,
    mode: 'code' as const,
    views: ALL_READY,
    checking: false,
    failed: false,
    locked: false,
    onChoose: vi.fn(),
    onOpenSettings: vi.fn(),
    ...overrides,
  };
  return { props, container: mount(<AgentPicker {...props} />) };
}

const item = (id: string) => document.querySelector<HTMLElement>(`[role^="menuitem"][data-id="${id}"]`);

describe('AgentPicker', () => {
  it('lists Codoptic and the four others, with Codoptic chosen by default', () => {
    const { container } = picker();
    act(() => container.querySelector<HTMLButtonElement>('[data-agent-picker]')?.click());
    expect(Array.from(document.querySelectorAll('[role^="menuitem"]')).map((el) => el.getAttribute('data-id'))).toEqual(['codoptic', 'claude-code', 'codex', 'antigravity', 'opencode', 'more']);
    expect(item('codoptic')?.getAttribute('aria-checked')).toBe('true');
  });

  it('a chosen agent is sent on to the conversation, and Codoptic clears it', () => {
    const { props, container } = picker();
    act(() => container.querySelector<HTMLButtonElement>('[data-agent-picker]')?.click());
    act(() => item('codex')?.click());
    expect(props.onChoose).toHaveBeenCalledWith({ id: 'codex' });
    expect(props.onOpenSettings).not.toHaveBeenCalled();
  });

  it('shows the chosen agent by name on the trigger', () => {
    const { container } = picker({ agent: { id: 'codex' } });
    expect(container.querySelector('[data-agent-picker]')?.getAttribute('aria-label')).toBe('Agent: Codex. Change');
  });

  it('an agent that is signed out cannot be chosen; the choice leads to Settings', () => {
    const { props, container } = picker({ views: [ready('claude-code', { signedIn: false, problem: 'Sign in first.' }), ready('codex'), ready('antigravity'), ready('opencode')] });
    act(() => container.querySelector<HTMLButtonElement>('[data-agent-picker]')?.click());
    expect(item('claude-code')?.textContent).toContain('Not signed in');
    act(() => item('claude-code')?.click());
    expect(props.onChoose).not.toHaveBeenCalled();
    expect(props.onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('lists only what is on this Mac, the chosen one always, and leads to Settings for the rest', () => {
    const { props, container } = picker({ agent: { id: 'codex' }, views: [ready('claude-code'), ready('codex', { installed: false }), ready('cursor'), ready('kimi', { installed: false }), ready('own:my-agent')] });
    act(() => container.querySelector<HTMLButtonElement>('[data-agent-picker]')?.click());
    expect(Array.from(document.querySelectorAll('[role^="menuitem"]')).map((el) => el.getAttribute('data-id'))).toEqual(['codoptic', 'codex', 'claude-code', 'cursor', 'own:my-agent', 'more']);
    expect(item('codex')?.textContent).toContain('Not installed');
    expect(item('own:my-agent')?.textContent).toContain('My agent');
    act(() => item('more')?.click());
    expect(props.onChoose).not.toHaveBeenCalled();
    expect(props.onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('shows the tightest window of the chosen agent’s plan, and says how old the reading is', () => {
    const readAt = Date.now() - 2 * 3_600_000;
    const { container } = picker({
      agent: { id: 'codex' },
      views: [ready('claude-code'), ready('codex', { allowance: { plan: 'Plus', readAt, windows: [{ name: '5 hours', usedPercent: 40 }, { name: 'Week', usedPercent: 82, resetsAt: Date.now() + 3 * 3_600_000 }] } }), ready('antigravity'), ready('opencode')],
    });
    act(() => container.querySelector<HTMLButtonElement>('[data-agent-picker]')?.click());
    const meter = document.querySelector<HTMLElement>('[role="meter"]');
    expect(meter?.getAttribute('aria-label')).toBe('Week used');
    expect(meter?.getAttribute('aria-valuenow')).toBe('82');
    expect(document.body.textContent).toContain('Week: 82% used');
    expect(document.body.textContent).toContain('Read 2 h ago');
  });

  it('shows no meter when the agent reports no allowance', () => {
    const { container } = picker({ agent: { id: 'codex' } });
    act(() => container.querySelector<HTMLButtonElement>('[data-agent-picker]')?.click());
    expect(document.querySelector('[role="meter"]')).toBeNull();
  });
});

describe('AgentModelPicker', () => {
  const codex = ready('codex', { models: [{ id: 'gpt-a', name: 'GPT A' }, { id: 'gpt-b', name: 'GPT B' }] });

  it('lists the agent’s own models with its default first, and the effort levels', () => {
    const onChange = vi.fn();
    const { container } = mountModel({ id: 'codex' }, codex, onChange);
    act(() => container.querySelector<HTMLButtonElement>('[data-model-picker]')?.click());
    expect(item('model:gpt-a')?.textContent).toContain('Its default');
    expect(item('effort:low')).not.toBeNull();
    expect(item('effort:medium')).not.toBeNull();
    expect(item('effort:high')).not.toBeNull();
  });

  it('choosing a model or effort keeps the agent and sets only that field', () => {
    const onChange = vi.fn();
    const { container } = mountModel({ id: 'codex', model: 'gpt-a' }, codex, onChange);
    act(() => container.querySelector<HTMLButtonElement>('[data-model-picker]')?.click());
    act(() => item('model:gpt-b')?.click());
    expect(onChange).toHaveBeenLastCalledWith({ id: 'codex', model: 'gpt-b' });
    act(() => container.querySelector<HTMLButtonElement>('[data-model-picker]')?.click());
    act(() => item('effort:high')?.click());
    expect(onChange).toHaveBeenLastCalledWith({ id: 'codex', model: 'gpt-a', effort: 'high' });
  });

  it('the trigger names the model the agent will use by default', () => {
    const { container } = mountModel({ id: 'codex' }, codex, vi.fn());
    expect(container.querySelector('[data-model-picker]')?.getAttribute('aria-label')).toBe('Model: GPT A. Change');
  });
});

function mountModel(agent: { id: 'codex'; model?: string; effort?: 'low' | 'medium' | 'high' }, view: AgentView, onChange: (next: unknown) => void) {
  return { container: mount(<AgentModelPicker agent={agent} view={view} locked={false} onChange={onChange} onOpenSettings={vi.fn()} />) };
}
