import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SplitConversations, type SplitConversationsProps } from '../SplitConversations';
import { closePane, type SplitState } from '../workspace/splitView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const split: SplitState = { slots: { a: 'one', b: 'two' }, ratio: 0.5, active: 'b' };

function renderSplit(props: Partial<SplitConversationsProps> & { containerWidth?: number }) {
  const handlers = {
    onActivate: vi.fn(),
    onClose: vi.fn(),
    onRatio: vi.fn(),
  };
  const mounts: Record<string, number> = {};
  const renderPane: SplitConversationsProps['renderPane'] = (slot, sessionId, active) => {
    mounts[slot] = (mounts[slot] ?? 0) + 1;
    return <input data-testid={`panel-${slot}`} data-session={sessionId ?? ''} data-active={String(active)} />;
  };
  const element = (current: Partial<SplitConversationsProps> & { containerWidth?: number }) => (
    <SplitConversations
      split={current.split === undefined ? split : current.split}
      fallbackSessionId={current.fallbackSessionId ?? 'one'}
      titles={{ a: 'First conversation', b: 'Second conversation' }}
      renderPane={renderPane}
      onActivate={handlers.onActivate}
      onClose={handlers.onClose}
      onRatio={handlers.onRatio}
      containerWidth={current.containerWidth ?? props.containerWidth ?? 1200}
    />
  );
  act(() => root.render(element(props)));
  return {
    ...handlers,
    mounts,
    rerender: (next: Partial<SplitConversationsProps>) => act(() => root.render(element(next))),
  };
}

const divider = () => host.querySelector<HTMLElement>('[role="separator"]')!;

it('shows one panel with the fallback conversation when there is no split', () => {
  renderSplit({ split: null, fallbackSessionId: 'solo' });
  expect(host.querySelectorAll('[role="separator"]').length).toBe(0);
  expect(host.querySelector('[data-testid="panel-a"]')?.getAttribute('data-session')).toBe('solo');
});

it('shows two panes with a divider, marks the active one, and reports the focused pane', () => {
  const view = renderSplit({});
  expect(divider().getAttribute('aria-valuenow')).toBe('50');
  expect(host.querySelector('[data-slot="b"]')?.getAttribute('data-active')).toBe('true');
  expect(host.querySelector('[data-slot="a"]')?.getAttribute('data-active')).toBeNull();
  act(() => host.querySelector<HTMLElement>('[data-testid="panel-a"]')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
  expect(view.onActivate).toHaveBeenCalledWith('a');
});

it('moves the divider with the arrow keys and makes it even on double-click', () => {
  const view = renderSplit({});
  act(() => divider().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })));
  expect(view.onRatio).toHaveBeenLastCalledWith(0.52);
  act(() => divider().dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })));
  expect(view.onRatio.mock.lastCall![0]).toBeLessThan(0.5);
  act(() => divider().dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  expect(view.onRatio).toHaveBeenLastCalledWith(0.5);
});

it('gives the divider the separator role with its bounds and an accessible name', () => {
  renderSplit({});
  const node = divider();
  expect(node.getAttribute('aria-orientation')).toBe('vertical');
  expect(node.getAttribute('aria-label')).toBe('Width of the two conversations');
  expect(node.tabIndex).toBe(0);
  expect(Number(node.getAttribute('aria-valuemin'))).toBeGreaterThan(0);
});

it('closes one pane through its own Close button', () => {
  const view = renderSplit({});
  const close = host.querySelector<HTMLButtonElement>('button[aria-label="Close First conversation"]')!;
  act(() => close.click());
  expect(view.onClose).toHaveBeenCalledWith('a');
});

it('shows only the active conversation with a switch when the window is too narrow for two', () => {
  const view = renderSplit({ containerWidth: 600 });
  expect(host.querySelector('[role="group"][aria-label="Switch conversation"]')).not.toBeNull();
  expect(divider().hidden).toBe(true);
  const left = host.querySelector<HTMLElement>('[data-slot="a"]')!;
  const right = host.querySelector<HTMLElement>('[data-slot="b"]')!;
  expect(left.classList.contains('hidden')).toBe(true);
  expect(right.classList.contains('hidden')).toBe(false);
  // Both panels stay mounted, so a draft in the hidden one survives.
  expect(view.mounts.a).toBeGreaterThan(0);
  const switchTo = [...host.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find((button) => button.textContent === 'First conversation')!;
  act(() => switchTo.click());
  expect(view.onActivate).toHaveBeenCalledWith('a');
});

it('brings the two panes back when the window is widened again', () => {
  const view = renderSplit({ containerWidth: 600 });
  view.rerender({ containerWidth: 1200 });
  expect(host.querySelector('[role="group"][aria-label="Switch conversation"]')).toBeNull();
  expect(divider().hidden).toBe(false);
});

it('keeps the surviving pane mounted, not remounted, when the other one closes', () => {
  const view = renderSplit({});
  const survivor = host.querySelector<HTMLElement>('[data-testid="panel-b"]')!;
  view.rerender({ split: closePane(split, 'a') });
  expect(host.querySelector('[data-testid="panel-b"]')).toBe(survivor);
  expect(host.querySelector('[role="separator"]')).toBeNull();
});

it('keeps the first conversation mounted when a second one is opened beside it', () => {
  const view = renderSplit({ split: null, fallbackSessionId: 'one' });
  const first = host.querySelector<HTMLElement>('[data-testid="panel-a"]')!;
  view.rerender({ split: { slots: { a: 'one', b: 'two' }, ratio: 0.5, active: 'b' } });
  expect(host.querySelector('[data-testid="panel-a"]')).toBe(first);
  expect(host.querySelector('[data-testid="panel-b"]')?.getAttribute('data-session')).toBe('two');
});
