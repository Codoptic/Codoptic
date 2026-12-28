// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RulesPanel } from '../RulesPanel';
import type { Act } from '../shared';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tic = { id: 'tic_1', name: 'Tic', colour: 'blue', about: '', createdAt: 1 } as const;
let container: HTMLDivElement;
let root: Root;
let onAct: ReturnType<typeof vi.fn>;

async function render(props: Partial<React.ComponentProps<typeof RulesPanel>> = {}) {
  await act(async () => {
    root.render(<RulesPanel tic={tic} policy={[]} remembered={[]} toolNames={['send_mail']} live act={onAct as unknown as Act} {...props} />);
  });
}

const buttonNamed = (label: string) => [...container.querySelectorAll('button')].find((item) => item.getAttribute('aria-label') === label || item.textContent?.trim() === label);

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  onAct = vi.fn(async () => ({ ok: true }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('Rules in Tic’s settings', () => {
  it('says what the built-in limits are, and shows an empty note with no rules', async () => {
    await render();
    expect(container.textContent).toContain('Built-in limits always stay');
    expect(container.textContent).toContain('No rules yet');
  });

  it('lists the person’s rules and remembered approvals together, each with a remove button', async () => {
    await render({
      policy: [{ id: 'r1', scope: { kind: 'change' }, effect: 'allow', createdAt: 1 }],
      remembered: [{ tool: 'send_mail', target: 'pat@example.com', createdAt: 1 }],
    });
    expect(container.textContent).toContain('Changing things on this Mac or in your accounts');
    expect(container.textContent).toContain('send mail, for pat@example.com');
    expect(buttonNamed('Remove rule: Changing things on this Mac or in your accounts')).toBeTruthy();
  });

  it('removes a rule with policy.remove and a remembered approval with rule.remove', async () => {
    await render({
      policy: [{ id: 'r1', scope: { kind: 'change' }, effect: 'allow', createdAt: 1 }],
      remembered: [{ tool: 'send_mail', target: 'pat@example.com', createdAt: 1 }],
    });
    await act(async () => { buttonNamed('Remove rule: Changing things on this Mac or in your accounts')!.click(); });
    expect(onAct).toHaveBeenCalledWith({ do: 'policy.remove', tic: 'tic_1', id: 'r1' });
    await act(async () => { buttonNamed('Remove rule: send mail, for pat@example.com')!.click(); });
    expect(onAct).toHaveBeenCalledWith({ do: 'rule.remove', tic: 'tic_1', tool: 'send_mail', target: 'pat@example.com' });
  });

  it('adds a rule for a kind with the chosen effect', async () => {
    await render();
    const form = container.querySelector('form')!;
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(onAct).toHaveBeenCalledWith({ do: 'policy.add', tic: 'tic_1', scope: { kind: 'read' }, effect: 'ask' });
  });

  it('changes a rule’s effect with policy.add for the same scope', async () => {
    await render({ policy: [{ id: 'r1', scope: { tool: 'send_mail' }, effect: 'ask', createdAt: 1 }] });
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="What Tic does: The send mail tool"]')!;
    expect(select.value).toBe('ask');
    await act(async () => {
      select.value = 'never';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onAct).toHaveBeenCalledWith({ do: 'policy.add', tic: 'tic_1', scope: { tool: 'send_mail' }, effect: 'never' });
  });

  it('turns every control off when the Mac cannot be reached', async () => {
    await render({ live: false });
    expect(buttonNamed('Add rule')!.disabled).toBe(true);
  });
});
