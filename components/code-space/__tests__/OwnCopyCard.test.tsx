import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OwnCopyCard } from '../OwnCopyCard';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
let answers: unknown[];
let calls: Array<Record<string, unknown>>;
// The card reads the copy as it opens; this is that first answer, apart from the queued ones.
let mountAnswer: unknown;

beforeEach(() => {
  answers = [];
  calls = [];
  mountAnswer = { ok: true, status: { branch: 'codoptic/session-sess-1-abc', folderKept: false, changes: [], notInCopy: [] } };
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    if (calls.length === 1) return new Response(JSON.stringify(mountAnswer), { status: 200 });
    return new Response(JSON.stringify(answers.shift() ?? {}), { status: 200 });
  }));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function show(extra: Partial<React.ComponentProps<typeof OwnCopyCard>> = {}) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => {
    root.render(<OwnCopyCard projectRoot="/work/demo" sessionId="sess-1" branch="codoptic/session-sess-1-abc" {...extra} />);
  });
}
const button = (name: string) => Array.from(document.querySelectorAll('button')).find((node) => (node.getAttribute('aria-label') ?? node.textContent)?.trim() === name) as HTMLButtonElement | undefined;
const press = (name: string) => act(async () => {
  button(name)?.click();
  await new Promise((done) => setTimeout(done, 0));
});

it('shows its branch, and the changes it made when asked', async () => {
  answers.push({ ok: true, status: { branch: 'codoptic/session-sess-1-abc', from: 'main', folderKept: false, changes: [{ file: 'new.txt', added: 2, deleted: 0 }] } });
  await show();
  expect(document.body.textContent).toContain('codoptic/session-sess-1-abc');
  await press('See the changes');
  expect(calls[1]).toMatchObject({ action: 'status', sessionId: 'sess-1', projectRoot: '/work/demo' });
  expect(document.body.textContent).toContain('new.txt +2 −0');
});

it('merges, and when the merge conflicts it names the files and keeps the card for another try', async () => {
  answers.push({ ok: false, reason: 'These files conflict: app.txt. Nothing was changed; resolve them on the branch and merge again.', conflicts: ['app.txt'] });
  await show();
  await press('Merge into the branch it started from');
  expect(calls[1]).toMatchObject({ action: 'merge' });
  expect(document.querySelector('[role="status"]')?.textContent).toContain('These files conflict: app.txt');
  expect(button('Merge into the branch it started from')?.disabled).toBe(false);
});

it('a successful merge says which branch it went into', async () => {
  answers.push({ ok: true, merged: 'abc', into: 'main' });
  await show();
  await press('Merge into the branch it started from');
  expect(document.querySelector('[role="status"]')?.textContent).toBe('Merged into main.');
});

it('deleting a copy that holds unsaved work asks first, and only "Delete anyway" forces it', async () => {
  answers.push({ ok: false, needsConfirm: true, unsaved: ['dist/out.js'] });
  answers.push({ ok: true, removed: true, branchKept: 'codoptic/session-sess-1-abc' });
  await show();
  await press('Delete the copy');
  expect(calls[1]).toMatchObject({ action: 'delete' });
  expect(calls[1]?.force).toBeUndefined();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('dist/out.js');
  await press('Delete anyway');
  expect(calls[2]).toMatchObject({ action: 'delete', force: true });
  expect(document.querySelector('[role="status"]')?.textContent).toContain('Its branch codoptic/session-sess-1-abc keeps the work');
});

it('names a problem the run reported, and says when the folder was removed', async () => {
  await show({ problem: 'The copy has changes that are not saved, so it is kept at /work/demo/.codoptic/copies/x.', removed: false });
  expect(document.body.textContent).toContain('The copy has changes that are not saved');
});

it('after a merge whose reply was lost, it reads the branch again and does not claim nothing changed', async () => {
  answers.push({ status: { branch: 'codoptic/session-sess-1-abc', from: 'main', folderKept: false, changes: [] } });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    if (calls.length === 1) return new Response(JSON.stringify(mountAnswer), { status: 200 });
    if (calls.length === 2) throw new TypeError('network connection lost');
    return new Response(JSON.stringify(answers.shift() ?? {}), { status: 200 });
  }));
  await show();
  await press('Merge into the branch it started from');
  expect(calls.map((call) => call.action)).toEqual(['status', 'merge', 'status']);
  const note = document.querySelector('[role="status"]')?.textContent ?? '';
  expect(note).not.toContain('Nothing was changed');
  expect(note).toContain('not known');
});

it('after a merge that conflicts, keeps the merge open and offers the conflict screen', async () => {
  answers.push({ ok: false, open: true, reason: 'These files conflict: app.txt. Settle them on the conflict screen. Your folder is not changed until then.', conflicts: ['app.txt'] });
  await show();
  await press('Merge into the branch it started from');
  // A conflict is kept for the conflict screen, not undone, so the merge asks for that.
  expect(calls[1]).toMatchObject({ action: 'merge', keep: true, sessionId: 'sess-1', projectRoot: '/work/demo' });
  expect(document.querySelector('[role="status"]')?.textContent).toContain('Settle them on the conflict screen');
  expect(document.body.textContent).toContain('Open the conflict screen');
});

it('says, as the card opens, which unsaved changes in the project folder the copy does not have', async () => {
  mountAnswer = { ok: true, status: { branch: 'codoptic/session-sess-1-abc', folderKept: false, changes: [], notInCopy: ['app.txt', 'draft.md'] } };
  await show();
  expect(document.body.textContent).toContain('2 unsaved files in your folder are not in this copy: app.txt, draft.md.');
});

it('says which commit the copy started from, and that uncommitted changes were not brought', async () => {
  mountAnswer = { ok: true, status: { branch: 'codoptic/session-sess-1-abc', from: 'main', startedFrom: 'a1b2c3d', folderKept: false, changes: [], notInCopy: [] } };
  await show();
  expect(document.body.textContent).toContain('Started from a1b2c3d, the last commit on main. Uncommitted changes are not brought into a copy.');
});

it('says the copy is stacked on a branch when it is', async () => {
  mountAnswer = { ok: true, status: { branch: 'codoptic/session-sess-1-abc', from: 'main', startedFrom: 'a1b2c3d', stackedOn: 'feature', folderKept: false, changes: [], notInCopy: [] } };
  await show();
  expect(document.body.textContent).toContain('Stacked on feature.');
});
