import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectBar } from '../ProjectBar';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, branches: [{ name: 'main', current: true }] }))));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const project = (git: boolean) => ({ id: 'p1', name: 'Demo', rootPath: '/tmp/demo', ...(git ? { git: { branch: 'main' } } : {}) }) as never;

async function show(options: { git?: boolean; on?: boolean; locked?: boolean; onChange?: (on: boolean) => void; withSwitch?: boolean }) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const ownCopy = options.withSwitch === false ? undefined : { on: options.on ?? false, onChange: options.onChange ?? vi.fn() };
  await act(async () => {
    root.render(<ProjectBar projects={[project(options.git ?? true)]} activeProject={project(options.git ?? true)} onSelectProject={vi.fn()} onOpenFolder={vi.fn()} onBranchSwitched={vi.fn()} locked={options.locked ?? false} ownCopy={ownCopy} />);
  });
}

const openBranchMenu = async () => {
  const trigger = document.querySelector('button[aria-label^="Branch:"]') as HTMLButtonElement;
  await act(async () => {
    trigger.click();
    await new Promise((done) => setTimeout(done, 0));
  });
};
const ownCopySwitch = () => document.querySelector('input[role="switch"]') as HTMLInputElement | null;

it('offers "Work in its own copy" as a switch in the branch menu, with one line of help', async () => {
  await show({ on: false });
  await openBranchMenu();
  const input = ownCopySwitch();
  expect(input).not.toBeNull();
  expect(input?.checked).toBe(false);
  expect(document.body.textContent).toContain('Work in its own copy');
  expect(document.body.textContent).toContain('Runs on a separate branch, so runs here do not share files.');
});

it('reports the change when the switch is turned on', async () => {
  const onChange = vi.fn();
  await show({ on: false, onChange });
  await openBranchMenu();
  await act(async () => ownCopySwitch()?.click());
  expect(onChange).toHaveBeenCalledWith(true);
});

it('is disabled while a run is working in the project', async () => {
  await show({ on: true, locked: true });
  await openBranchMenu();
  expect(ownCopySwitch()?.disabled).toBe(true);
  expect(ownCopySwitch()?.checked).toBe(true);
});

it('is not offered when no ownCopy is given (a folder that is not a git repository has no branch menu)', async () => {
  await show({ git: false, withSwitch: false });
  expect(document.querySelector('button[aria-label^="Branch:"]')).toBeNull();
  expect(ownCopySwitch()).toBeNull();
});

describe('the branch menu with an own copy', () => {
  const branches = [{ name: 'main', current: true }, { name: 'feature', current: false }, { name: 'old', current: false, remote: 'origin' }];
  const renderWith = async (ownCopy: Record<string, unknown>) => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, branches }))));
    const onBranchSwitched = vi.fn();
    await act(async () => {
      root.render(<ProjectBar projects={[project(true)]} activeProject={project(true)} onSelectProject={vi.fn()} onOpenFolder={vi.fn()} onBranchSwitched={onBranchSwitched} locked={false} ownCopy={ownCopy as never} />);
    });
    return { onBranchSwitched };
  };
  const itemNamed = (name: string) => [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"], [role="menuitemradio"]')].find((item) => item.textContent?.trim().startsWith(name)) as HTMLButtonElement | undefined;

  it('picking another branch stacks the copy on it, and the folder stays on its own branch', async () => {
    const onFromChange = vi.fn();
    const { onBranchSwitched } = await renderWith({ on: true, onChange: vi.fn(), from: null, onFromChange });
    await openBranchMenu();
    await act(async () => { itemNamed('feature')?.click(); await new Promise((done) => setTimeout(done, 0)); });
    expect(onFromChange).toHaveBeenCalledWith('feature');
    expect(onBranchSwitched).not.toHaveBeenCalled();
  });

  it('picking the branch the folder is on clears the stacking', async () => {
    const onFromChange = vi.fn();
    await renderWith({ on: true, onChange: vi.fn(), from: 'feature', onFromChange });
    await openBranchMenu();
    await act(async () => { itemNamed('main')?.click(); await new Promise((done) => setTimeout(done, 0)); });
    expect(onFromChange).toHaveBeenCalledWith(null);
  });

  it('says it is stacked on the branch, in the trigger and its name', async () => {
    await renderWith({ on: true, onChange: vi.fn(), from: 'feature', onFromChange: vi.fn() });
    const trigger = document.querySelector('button[aria-label^="Branch:"]') as HTMLButtonElement;
    expect(trigger.textContent).toContain('Stacked on feature');
    expect(trigger.getAttribute('aria-label')).toContain('its own copy, stacked on feature');
  });

  it('a branch only on the remote cannot be the start of a copy yet', async () => {
    await renderWith({ on: true, onChange: vi.fn(), from: null, onFromChange: vi.fn() });
    await openBranchMenu();
    expect(itemNamed('old')?.disabled).toBe(true);
  });
});
