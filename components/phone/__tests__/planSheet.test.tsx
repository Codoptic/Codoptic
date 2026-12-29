import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CopyView, PlanView } from '@/lib/remote/types';
import { CopySheet, PlanSheet } from '../PlanSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const plan: PlanView = { text: '# Login', version: 1, steps: [{ index: 0, title: 'Add a form' }, { index: 1, title: 'Check it' }], versions: [{ version: 1, at: 1 }] };
const copy: CopyView = { branch: 'codoptic/a', into: 'main', folder: true, files: [{ path: 'a.txt', added: 1, removed: 0 }] };

let root: Root;
let host: HTMLDivElement;
let bodies: Array<Record<string, unknown>>;
let answer: object;
beforeEach(() => {
  localStorage.clear();
  bodies = [];
  answer = { ok: true, said: 'Done.' };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (!init?.body) return Response.json(url.endsWith('/plan') ? plan : copy);
    bodies.push(JSON.parse(String(init.body)));
    return Response.json(answer);
  }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const button = (label: string) => [...document.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') ?? node.textContent ?? '').trim().startsWith(label)) as HTMLButtonElement;
const press = (label: string) => act(async () => button(label).click());
const write = (text: string) => act(() => { const box = document.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text); box.dispatchEvent(new Event('input', { bubbles: true })); });
const none = () => undefined;

describe('PlanSheet', () => {
  it('collects comments on steps and on the whole plan, and sends them once', async () => {
    await act(async () => root.render(<PlanSheet runId="r" live onClose={none} onSaid={none} />));
    await press('Comment on: Check it');
    write('Use Playwright');
    await press('Add comment');
    await press('Comment on: Add a form');
    write('Smaller');
    await press('Add comment');
    expect(button('Build it')).toBeUndefined();
    await press('Send 2 comments');
    expect(bodies).toEqual([expect.objectContaining({ do: 'revise', runId: 'r', version: 1, comments: [{ step: 1, text: 'Use Playwright' }, { step: 0, text: 'Smaller' }] })]);
  });

  it('builds the plan', async () => {
    const onClose = vi.fn();
    await act(async () => root.render(<PlanSheet runId="r" live onClose={onClose} onSaid={none} />));
    await press('Build it');
    expect(bodies).toEqual([expect.objectContaining({ do: 'build', runId: 'r' })]);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('CopySheet', () => {
  it('offers the agent when the merge conflicts', async () => {
    await act(async () => root.render(<CopySheet runId="r" live onClose={none} onSaid={none} />));
    answer = { ok: false, code: 'conflict', said: 'These files conflict: a.txt.' };
    await press('Merge into main');
    expect(document.body.textContent).toContain('These files conflict: a.txt.');
    answer = { ok: true, said: 'Started.' };
    // The choices made on the phone are not used by the agent, so it asks first.
    window.confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    await press('Let the agent solve it');
    expect(bodies).toHaveLength(1);
    await press('Let the agent solve it');
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Choices made on this phone are not used'));
    expect(bodies[1]).toMatchObject({ do: 'say', mode: 'code', text: expect.stringContaining('Merge the branch main into this branch') });
  });

  it('deletes only after a second yes when work would be lost', async () => {
    await act(async () => root.render(<CopySheet runId="r" live onClose={none} onSaid={none} />));
    answer = { ok: false, code: 'would_lose', said: 'These files are only in the copy.' };
    await press('Delete copy');
    await press('Delete anyway');
    expect(bodies.map(({ to, force }) => [to, force])).toEqual([['delete', undefined], ['delete', true]]);
  });
});
