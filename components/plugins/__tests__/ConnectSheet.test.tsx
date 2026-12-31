import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectSheet } from '../ConnectSheet';
import { addAction } from '../AddByAddress';
import { needsPolling } from '../usePlugins';
import { CATALOGUE } from '@/lib/plugins/catalogue';
import type { CatalogueApp, ConnectedApp, PluginAction, PluginAnswer } from '@/lib/plugins/types';

type Run = (key: string, action: PluginAction) => Promise<PluginAnswer | null>;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal = function show() {
  this.open = true;
};
HTMLDialogElement.prototype.close = function close() {
  this.open = false;
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const byId = (id: string) => CATALOGUE.find((app) => app.id === id) as CatalogueApp;
const button = (text: string) => Array.from(document.querySelectorAll('dialog button')).find((b) => b.textContent === text) as HTMLButtonElement | undefined;

async function mount(app: CatalogueApp, run: Run = async () => null, onOn = vi.fn()) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root?.render(<ConnectSheet app={app} run={run} onClose={vi.fn()} onOn={onOn} />));
  return { run, onOn };
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('ConnectSheet', () => {
  it('offers Reading and Changes with the defaults set, for a browser sign-in', async () => {
    await mount(byId('aws'));
    expect(document.querySelector('[role="radiogroup"][aria-label="Reading"] [aria-checked="true"]')?.textContent).toBe('By itself');
    expect(document.querySelector('[role="radiogroup"][aria-label="Changes"] [aria-checked="true"]')?.textContent).toBe('Ask me');
  });

  it('keeps Connect off until a key is typed, for a key sign-in, and says it is kept in the keychain', async () => {
    await mount(byId('firecrawl'));
    expect(button('Connect')?.disabled).toBe(true);
    expect(document.body.textContent).toContain("Kept in your Mac's keychain.");
  });

  it('shows the exact command for an app on this Mac', async () => {
    await mount(byId('azure'));
    expect(document.querySelector('code')?.textContent).toBe('npx -y @azure/mcp@3.0.3 server start');
  });

  it('after a press, says it waits for the page to finish the sign-in, with a link to open it again', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const waiting: ConnectedApp = { id: 'aws', name: 'AWS', catalogue: byId('aws'), where: 'https://aws-mcp.us-east-1.api.aws/mcp', state: 'connecting', tools: [], defaults: { read: 'allow', write: 'ask' }, agents: { code: true, tic: true } };
    const run = vi.fn<Run>(async () => ({ ok: true, open: 'https://aws.example/sign-in', view: { connected: [waiting], catalogue: [...CATALOGUE] } }));
    await mount(byId('aws'), run);
    await act(async () => button('Connect')?.click());
    expect(document.body.textContent).toContain('Finish signing in on the page that opened.');
    expect(Array.from(document.querySelectorAll('a')).some((a) => a.getAttribute('href') === 'https://aws.example/sign-in')).toBe(true);
    expect(button('Cancel')).toBeDefined();
  });

  it('says the app is on with its first try once the service says so', async () => {
    const on: ConnectedApp = { id: 'neon', name: 'Neon', catalogue: byId('neon'), where: 'x', state: 'on', tools: [], defaults: { read: 'allow', write: 'ask' }, agents: { code: true, tic: true } };
    const run = vi.fn<Run>(async () => ({ ok: true, view: { connected: [on], catalogue: [...CATALOGUE] } }));
    const { onOn } = await mount(byId('neon'), run);
    await act(async () => button('Connect')?.click());
    expect(onOn).toHaveBeenCalledWith('Neon is on. Try: Find my slowest queries');
  });
});

describe('addAction and polling', () => {
  it('sends an address as an address and anything else as a command', () => {
    expect(addAction('Mine', 'https://mcp.example.com/mcp', '')).toEqual({ do: 'add', name: 'Mine', url: 'https://mcp.example.com/mcp' });
    expect(addAction('Local', 'npx -y tool', 'k')).toEqual({ do: 'add', name: 'Local', command: 'npx -y tool', key: 'k' });
  });

  it('asks again only while an app is signing in', () => {
    const app = (state: ConnectedApp['state']): ConnectedApp => ({ id: state, name: state, catalogue: null, where: '', state, tools: [], defaults: { read: 'allow', write: 'ask' }, agents: { code: false, tic: false } });
    expect(needsPolling([app('on'), app('failed')])).toBe(false);
    expect(needsPolling([app('on'), app('connecting')])).toBe(true);
  });
});
