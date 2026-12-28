import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolServersScreen } from '../ToolServersScreen';
import type { ServerStatus } from '@/lib/code-space/runtime/mcp/serverStatus';

// The Tool servers screen (MCP audit G1, G2, G7): each row names its state in words, signing in opens the provider's page only
// on the person's click, and a failed load shows the server's own message.

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROWS: ServerStatus[] = [
  { name: 'docs', scope: 'user', transport: 'http', target: 'https://docs.example.test', disabled: false, state: 'connected', tools: ['echo'], signedIn: true },
  { name: 'wiki', scope: 'user', transport: 'http', target: 'https://wiki.example.test', disabled: false, state: 'needs_sign_in', tools: [], reason: 'Sign in to use this server.', signedIn: false },
  { name: 'spare', scope: 'user', transport: 'stdio', target: 'spare-server', disabled: true, state: 'off', tools: [] },
];

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let calls: Array<{ url: string; method: string }> = [];

const PLUGIN = {
  name: 'tools', source: 'user', digest: 'a'.repeat(64), approved: false, skills: ['lint'], commands: [], agents: [], hookEvents: ['PostToolUse'], servers: ['tools-fx'], problems: [],
};

function answer(url: string, init?: RequestInit): Response {
  calls.push({ url, method: init?.method ?? 'GET' });
  if (url.startsWith('/api/code-space/mcp/status')) return Response.json({ servers: ROWS, findings: [], plugins: [PLUGIN] });
  if (url === '/api/code-space/mcp/plugins') return Response.json({ ok: true });
  if (url === '/api/code-space/mcp/connect') return Response.json({ authorizationUrl: 'https://auth.example.test/authorize?client=x', alreadyAuthorized: false });
  return Response.json({ error: 'not stubbed' }, { status: 404 });
}

async function render(rootPath: string | null = '/work/project') {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<ToolServersScreen rootPath={rootPath} />);
  });
  // The first load resolves on the next tick.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return container;
}

const openPlugins = async (screen: HTMLElement) => {
  const tab = Array.from(screen.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((item) => item.textContent?.startsWith('Plugins'));
  await act(async () => tab!.click());
};

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => answer(String(input), init)));
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe('ToolServersScreen', () => {
  it('names each server\'s state in words, with its tool count', async () => {
    const screen = await render();
    expect(screen.textContent).toContain('Connected');
    expect(screen.textContent).toContain('1 tool');
    expect(screen.textContent).toContain('Needs sign-in');
    expect(screen.textContent).toContain('Off');
    expect(screen.querySelector('[data-state="needs_sign_in"]')).not.toBeNull();
  });

  it('shows what a server runs before the button that approves it', async () => {
    const sent: unknown[] = [];
    const waiting = { name: 'desk', scope: 'project', transport: 'stdio', target: 'node', disabled: false, state: 'needs_approval', tools: [], approval: { card: 'Command: node desk.mjs', fingerprint: 'b'.repeat(64) } };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('/api/code-space/mcp/servers')) { sent.push(JSON.parse(String(init?.body))); return Response.json({ ok: true }); }
      return Response.json({ servers: [waiting], findings: [], plugins: [] });
    }));
    const screen = await render();
    const button = (word: string) => Array.from(screen.querySelectorAll('button')).find((item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === word || item.textContent?.trim() === word);
    expect(button('Approve')).toBeUndefined();
    await act(async () => button('Review desk')!.click());
    expect(screen.textContent).toContain('Command: node desk.mjs');
    await act(async () => button('Approve')!.click());
    expect(sent).toEqual([{ action: 'approve', projectRoot: '/work/project', name: 'desk', fingerprint: 'b'.repeat(64) }]);
  });

  it('shows Sign in for a remote server that needs it, and Sign out for one that is signed in', async () => {
    const screen = await render();
    const buttons = Array.from(screen.querySelectorAll('button')).map((button) => button.getAttribute('aria-label') ?? button.textContent?.trim());
    expect(buttons).toContain('Sign in to wiki');
    expect(buttons).toContain('Sign out of docs');
  });

  it('opens the provider\'s page only when Sign in is clicked, and names its host first', async () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const screen = await render();
    expect(open).not.toHaveBeenCalled();
    const signIn = Array.from(screen.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Sign in to wiki' && button.closest('[data-state="needs_sign_in"]'));
    await act(async () => {
      signIn?.click();
    });
    expect(calls.some((call) => call.url === '/api/code-space/mcp/connect' && call.method === 'POST')).toBe(true);
    expect(open).toHaveBeenCalledWith('https://auth.example.test/authorize?client=x', '_blank', 'noopener,noreferrer');
    expect(screen.textContent).toContain('auth.example.test');
  });

  it('shows the server\'s own message when the list cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Trust this folder first.' }, { status: 409 })));
    const screen = await render();
    expect(screen.querySelector('[role="alert"]')?.textContent).toContain('Trust this folder first.');
  });

  it('asks for a project first, and makes no request without one', async () => {
    const screen = await render(null);
    expect(screen.textContent).toContain('Open a project first');
    expect(calls).toHaveLength(0);
  });

  it('shows what a plugin adds, and approves it at the digest the person was shown', async () => {
    const screen = await render();
    expect(screen.textContent).not.toContain('PostToolUse');
    await openPlugins(screen);
    const section = screen.querySelector('#plugins')?.closest('section');
    expect(section?.textContent).toContain('tools');
    expect(section?.textContent).toContain('Not approved');
    expect(section?.textContent).toContain('Adds 1 skill; servers: tools-fx; hooks for PostToolUse (run once approved; events this build does not fire never run).');
    const approve = [...(section?.querySelectorAll('button') ?? [])].find((button) => button.textContent === 'Approve');
    expect(approve).toBeTruthy();
    await act(async () => {
      approve?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const post = calls.find((call) => call.url === '/api/code-space/mcp/plugins' && call.method === 'POST');
    expect(post).toBeTruthy();
  });

  it('does not say "None yet" when the server list failed to load, and offers Try again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'The tool servers could not be read' }, { status: 500 })));
    const screen = await render();
    expect(screen.textContent).not.toContain('None yet');
    const alert = screen.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('could not be read');
    expect(Array.from(screen.querySelectorAll('button')).some((button) => button.getAttribute('aria-label') === 'Try again' || button.textContent?.includes('Try again'))).toBe(true);
  });

  it('says when the plugin list failed to load, instead of showing nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => (String(input).startsWith('/api/code-space/mcp/status') ? Response.json({ servers: ROWS, findings: [] }) : answer(String(input)))));
    const screen = await render();
    await openPlugins(screen);
    const section = screen.querySelector('[aria-labelledby="plugins"]')?.closest('section');
    expect(section?.querySelector('[role="alert"]')?.textContent).toContain('plugins could not be read');
    expect(section?.textContent).not.toContain('No plugins in your plugin folder');
  });
});
