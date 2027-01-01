import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImproveCard } from '../ImproveCard';
import type { ImproveCardProposal, ImproveProvider } from '@/lib/code-space/client/improveRequests';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
const provider: ImproveProvider = { providerId: 'x', model: 'y', apiKey: '' };

function render(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}
function rerender(node: React.ReactElement) {
  act(() => root?.render(node));
}
function field(label: string): HTMLInputElement {
  const input = [...(container?.querySelectorAll('input') ?? [])].find((item) => item.closest('label, div')?.textContent?.includes(label));
  if (!input) throw new Error(`no field ${label}`);
  return input as HTMLInputElement;
}
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function button(name: string): HTMLButtonElement {
  const found = [...(container?.querySelectorAll('button') ?? [])].find((item) => item.textContent?.trim() === name);
  if (!found) throw new Error(`no button ${name}`);
  return found;
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

const blank = (reason: string): ImproveCardProposal => ({ sentence: 'make the build faster', settings: { command: '', rule: { kind: 'line', pattern: '' }, direction: 'lower' }, reason });
const answered = (command: string, pattern: string): ImproveCardProposal => ({ sentence: 'make the build faster', settings: { command, rule: { kind: 'line', pattern }, direction: 'lower' }, reason: 'Reads the build time.' });

describe('ImproveCard while the model is asked', () => {
  it('shows the working line and holds Start until the answer comes', () => {
    const onStarted = vi.fn();
    render(<ImproveCard card={blank('Working out the measure...')} pending projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={onStarted} />);
    expect(container?.textContent).toContain('Working out the measure...');
    expect(button('Start').getAttribute('aria-disabled')).toBe('true');
  });

  it('fills the fields when the answer comes', () => {
    render(<ImproveCard card={blank('Working out the measure...')} pending projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    rerender(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    expect(field('Command that prints the number').value).toBe('npm run bench');
    expect(field('Pattern around the number').value).toBe('time: ([0-9.]+)');
    expect(container?.textContent).toContain('Reads the build time.');
  });

  it('never overwrites a field the person has typed into', () => {
    render(<ImproveCard card={blank('Working out the measure...')} pending projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    type(field('Command that prints the number'), 'make bench');
    rerender(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    expect(field('Command that prints the number').value).toBe('make bench');
    expect(field('Pattern around the number').value).toBe('time: ([0-9.]+)');
  });

  it('closes through the Close button', () => {
    const onClose = vi.fn();
    render(<ImproveCard card={blank('Say which number to improve, or fill in the card.')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} onClose={onClose} />);
    act(() => button('Close').click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
