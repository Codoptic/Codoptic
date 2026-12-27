import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerQuestionForm } from '../ServerQuestionForm';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const question = { server: 'docs', message: 'Which page?', fields: [{ name: 'page', title: 'Page', kind: 'text', required: true }] };

function render(props: Partial<React.ComponentProps<typeof ServerQuestionForm>> = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(<ServerQuestionForm question={question} disabled={false} onSend={vi.fn()} onDecline={vi.fn()} {...props} />));
  return container;
}

describe('ServerQuestionForm', () => {
  it('ties a missing required answer to its field, so the field is marked and named as invalid', () => {
    const onSend = vi.fn();
    const el = render({ onSend });
    act(() => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    const input = el.querySelector('input')!;
    const alert = el.querySelector('[role="alert"]')!;
    expect(alert.textContent).toBe('Page is needed.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('says why it is held when another request is in progress', () => {
    const el = render({ disabled: true });
    expect(el.textContent).toContain('Answer after the request in progress finishes.');
    expect(el.querySelector('input')!.disabled).toBe(true);
  });
});
