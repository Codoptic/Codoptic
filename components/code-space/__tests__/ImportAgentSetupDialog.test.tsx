import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImportAgentSetupDialog } from '../workspace/ImportAgentSetupDialog';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const CANDIDATES = [
  { id: 'a'.repeat(24), kind: 'command', name: 'fix', sourceTool: 'claude', scope: 'project', sourcePath: '.claude/commands/fix.md', description: 'Fix a bug', exists: false, notes: [] },
  { id: 'b'.repeat(24), kind: 'mcp', name: 'github', sourceTool: 'claude', scope: 'project', sourcePath: '.mcp.json (server "github")', description: 'Runs a local command', exists: true, notes: [], mcp: { transport: 'stdio', target: '/usr/local/bin/gh-mcp', args: ['--token', '<TOKEN>'], setNames: ['TOKEN'] } },
  { id: 'c'.repeat(24), kind: 'agent', name: 'reviewer', sourceTool: 'claude', scope: 'project', sourcePath: '.claude/agents/reviewer.md', description: '', exists: false, problem: 'Codoptic cannot read this agent file: tools must be a list', notes: [] },
];

async function render(fetchImpl: typeof fetch, onClose = vi.fn()) {
  vi.stubGlobal('fetch', fetchImpl);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<ImportAgentSetupDialog rootPath="/repo" onClose={onClose} />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return onClose;
}

const byLabel = (label: string) => container?.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
const buttonText = (text: string) => Array.from(container?.querySelectorAll('button') ?? []).find((b) => b.textContent?.trim() === text);

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe('ImportAgentSetupDialog', () => {
  it('lists what was found, disables what cannot be imported, and keeps the import button off until something is ticked', async () => {
    await render(async () => json({ candidates: CANDIDATES, findings: ['.codex/config.toml: Codoptic cannot read TOML yet'] }));
    expect(container?.textContent).toContain('fix');
    expect(container?.textContent).toContain('Codoptic already has this');
    expect(container?.textContent).toContain('After import, set these in mcp.json: TOKEN');
    expect(byLabel('Import reviewer')?.disabled).toBe(true);
    expect(container?.textContent).toContain('Cannot import: Codoptic cannot read this agent file');
    expect(buttonText('Import selected')?.disabled).toBe(true);
  });

  it('posts only the ticked ids, with replace only where it was ticked, and shows the result', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (String(url).endsWith('/scan')) return json({ candidates: CANDIDATES, findings: [] });
      return json({ outcomes: [{ id: 'a'.repeat(24), name: 'fix', kind: 'command', status: 'imported', notes: [] }], findings: [] });
    });
    await render(fetchImpl as unknown as typeof fetch);
    await act(async () => {
      byLabel('Import fix')?.click();
    });
    await act(async () => {
      byLabel('Import github')?.click();
    });
    const replaceBox = container?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(replaceBox?.length).toBeGreaterThan(0);
    await act(async () => {
      buttonText('Import selected')?.click();
    });
    const importCall = calls.find((c) => c.url.endsWith('/import'));
    expect(importCall?.body).toMatchObject({ rootPath: '/repo', items: [{ id: 'a'.repeat(24), replace: false }, { id: 'b'.repeat(24), replace: false }] });
    expect(container?.textContent).toContain('Imported');
    expect(JSON.stringify(calls)).not.toContain('TOKEN_VALUE');
  });

  it('shows a plain error when the scan fails, and closes on Escape', async () => {
    const onClose = await render(async () => json({ error: 'Invalid repository path' }, 400));
    expect(container?.querySelector('[role="alert"]')?.textContent).toContain('Invalid repository path');
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalled();
  });
});
