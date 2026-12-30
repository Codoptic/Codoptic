import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginDetail } from '../PluginDetail';
import { CATALOGUE } from '@/lib/plugins/catalogue';
import type { AppTool, ConnectedApp, PluginAction } from '@/lib/plugins/types';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal = function show() {
  this.open = true;
};
HTMLDialogElement.prototype.close = function close() {
  this.open = false;
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const tool = (name: string, kind: AppTool['kind'], alwaysAsks = false): AppTool => ({ name, description: `Does ${name}`, kind, permission: 'ask', alwaysAsks });

const neon = (over: Partial<ConnectedApp> = {}): ConnectedApp => ({
  id: 'neon',
  name: 'Neon',
  catalogue: CATALOGUE.find((app) => app.id === 'neon') ?? null,
  where: 'https://mcp.neon.tech/mcp',
  state: 'on',
  tools: [tool('run_sql', 'read'), tool('drop_table', 'delete', true), tool('create_branch', 'write')],
  defaults: { read: 'allow', write: 'ask' },
  agents: { code: true, tic: false },
  ...over,
});

async function render(app: ConnectedApp, run: (key: string, action: PluginAction) => Promise<null>, onClose = vi.fn()) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root?.render(<PluginDetail app={app} run={run} onClose={onClose} />));
  return { el: container, onClose };
}

const buttonNamed = (text: string) => Array.from(document.querySelectorAll('dialog button')).find((b) => b.textContent === text) as HTMLButtonElement | undefined;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('PluginDetail', () => {
  it('groups tools as Reads, Changes and Deletes, and lets a tool that always asks only be Asked or Blocked', async () => {
    await render(neon(), vi.fn(async () => null));
    const text = document.querySelector('[aria-label="Tools"]')?.textContent ?? '';
    expect(text.indexOf('Reads')).toBeLessThan(text.indexOf('Changes'));
    expect(text.indexOf('Changes')).toBeLessThan(text.indexOf('Deletes'));
    expect(text).toContain('Always asks');
    const deleteGroup = document.querySelector('[role="radiogroup"][aria-label="drop_table permission"]');
    expect(Array.from(deleteGroup?.querySelectorAll('button') ?? []).map((b) => b.textContent)).toEqual(['Ask', 'Block']);
  });

  it('shows a search only for more than twelve tools', async () => {
    await render(neon(), vi.fn(async () => null));
    expect(document.querySelector('input[type="search"]')).toBeNull();
    const many = Array.from({ length: 13 }, (_, i) => tool(`tool_${i}`, 'read'));
    await act(async () => root?.render(<PluginDetail app={neon({ tools: many })} run={vi.fn(async () => null)} onClose={vi.fn()} />));
    expect(document.querySelector('input[type="search"]')).not.toBeNull();
  });

  it('asks once in place before it removes an app', async () => {
    const run = vi.fn(async () => null);
    await render(neon(), run);
    await act(async () => buttonNamed('Remove')?.click());
    expect(run).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Its tools stop for Code and Tic.');
    await act(async () => buttonNamed('Keep it')?.click());
    expect(run).not.toHaveBeenCalled();
  });

  it('offers Sign in again when the sign-in ended, and Check now when it did not answer', async () => {
    const run = vi.fn(async () => null);
    await render(neon({ state: 'expired' }), run);
    expect(buttonNamed('Sign in again')).toBeDefined();
    await act(async () => root?.render(<PluginDetail app={neon({ state: 'failed' })} run={run} onClose={vi.fn()} />));
    await act(async () => buttonNamed('Check now')?.click());
    expect(run).toHaveBeenCalledWith('check:neon', { do: 'check', id: 'neon' });
  });

  it('offers a try in Tic and in Code', async () => {
    await render(neon(), vi.fn(async () => null));
    const links = Array.from(document.querySelectorAll('a')).map((a) => a.textContent);
    expect(links).toEqual(expect.arrayContaining(['Ask in Tic', 'Ask in Code']));
  });
});

describe('PluginDetail: order and words', () => {
  const sections = () => Array.from(document.querySelectorAll<HTMLElement>('dialog section[aria-label]')).map((section) => section.getAttribute('aria-label'));
  const advancedPart = () => Array.from(document.querySelectorAll<HTMLDetailsElement>('details')).find((d) => d.querySelector('summary')?.textContent === 'Advanced');

  it('shows the state first and the address last, in a closed Advanced part', async () => {
    await render(neon(), vi.fn(async () => null));
    expect(sections()).toEqual(['State', 'Try asking', 'Who may use it', 'Reading and Changes', 'Tools', 'Turn off, sign out or remove', 'Advanced']);
    const advanced = advancedPart();
    expect(advanced?.querySelector('summary')?.textContent).toBe('Advanced');
    expect(advanced?.open).toBe(false);
    expect(advanced?.textContent).toContain('https://mcp.neon.tech/mcp');
  });

  it('says an app added by address in the Advanced part', async () => {
    await render(neon({ catalogue: null, where: 'https://mcp.sentry.dev/mcp' }), vi.fn(async () => null));
    expect(advancedPart()?.textContent).toContain('Added by address or command');
  });

  it('shows a tool name as words, with the exact name in its tooltip', async () => {
    await render(neon(), vi.fn(async () => null));
    const name = document.querySelector<HTMLElement>('[title="run_sql"]');
    expect(name?.textContent).toBe('run sql');
  });

  it('clips a tool description to one line that can be opened', async () => {
    await render(neon(), vi.fn(async () => null));
    const line = Array.from(document.querySelectorAll<HTMLDetailsElement>('details')).find((d) => d.querySelector('summary')?.textContent === 'Does run_sql');
    expect(line?.open).toBe(false);
    await act(async () => line?.querySelector('summary')?.click());
    expect(line?.open).toBe(true);
    expect(line?.textContent).toContain('Does run_sql');
  });

  it('says what still asks under Changes when they are By itself', async () => {
    await render(neon({ defaults: { read: 'allow', write: 'allow' } }), vi.fn(async () => null));
    expect(document.body.textContent).toContain('Still asks: deleting, spending, and any change while the chat holds private or outside words.');
  });

  it('does not say what still asks when Changes asks first', async () => {
    await render(neon(), vi.fn(async () => null));
    expect(document.body.textContent).not.toContain('Still asks');
  });
});
