import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeSpaceEvals } from '../CodeSpaceEvals';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.unstubAllGlobals();
});

const model = { providerId: 'freerouter', model: 'free-model' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const button = (name: string) => [...container!.querySelectorAll('button')].find((item) => item.textContent?.trim() === name) as HTMLButtonElement | undefined;
const setValue = (element: HTMLTextAreaElement | HTMLInputElement, value: string) => {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
};
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const bodiesOf = (fetchMock: ReturnType<typeof vi.fn>) => fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);

describe('E3: the examples panel says what happened and can add an example', () => {
  it('a failed list says so, and does not stay on "Loading examples…"', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { do: string };
      if (body.do === 'list') return json({ error: 'That item has no valid name.' }, 409);
      return json({ error: 'nope' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root!.render(<CodeSpaceEvals projectRoot="/p" item="skill:Bad_Name" copy="project" model={model} />));
    await flush();
    expect(container!.textContent).not.toContain('Loading examples');
    expect(container!.querySelector('[role="alert"]')?.textContent).toContain('no valid name');
  });

  it('an example is typed by hand and added with its check', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { do: string };
      if (body.do === 'add') return json({ id: 'abc' }, 201);
      if (body.do === 'list') return json({ cases: [] });
      return json({ text: 'Be brief.' });
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root!.render(<CodeSpaceEvals projectRoot="/p" item="agent:notes" copy="project" model={model} />));
    await flush();
    await act(async () => button('Add an example')!.click());
    const input = container!.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => setValue(input, 'List the notes'));
    const check = container!.querySelector('select') as HTMLSelectElement;
    await act(async () => { check.value = 'contains'; check.dispatchEvent(new Event('change', { bubbles: true })); });
    const text = container!.querySelector('input') as HTMLInputElement;
    await act(async () => setValue(text, 'notes'));
    await act(async () => button('Add example')!.click());
    await flush();
    const added = bodiesOf(fetchMock).find((body) => body.do === 'add');
    expect(added).toMatchObject({ item: 'agent:notes', input: 'List the notes', checks: [{ kind: 'contains', text: 'notes' }] });
    expect(container!.textContent).toContain('Example added.');
  });

  it('the last finished run can be saved as an example, and the panel says which run it is', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { do: string };
      if (body.do === 'save') return json({ id: 'abc' });
      if (body.do === 'list') return json({ cases: [] });
      return json({ text: 'Be brief.' });
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root!.render(<CodeSpaceEvals projectRoot="/p" item="skill:tidy" copy="project" model={model} lastRunId="run-12345" lastRunRequest="Tidy my note" />));
    await flush();
    expect(container!.textContent).toContain('Last run: Tidy my note');
    await act(async () => button('Save the last run as an example')!.click());
    await flush();
    expect(bodiesOf(fetchMock).find((body) => body.do === 'save')).toMatchObject({ runId: 'run-12345', item: 'skill:tidy' });
    expect(container!.textContent).toContain('Saved as an example.');
  });
});

describe('V1-E6 point 3: keyboard focus is never lost to the page', () => {
  it('after an example is added, focus goes to "Add an example", not to the page body', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { do: string };
      if (body.do === 'add') return json({ id: 'abc' }, 201);
      if (body.do === 'list') return json({ cases: [] });
      return json({ text: 'Be brief.' });
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root!.render(<CodeSpaceEvals projectRoot="/p" item="agent:notes" copy="project" model={model} />));
    await flush();
    await act(async () => button('Add an example')!.click());
    await act(async () => setValue(container!.querySelector('textarea') as HTMLTextAreaElement, 'List the notes'));
    await act(async () => { const check = container!.querySelector('select') as HTMLSelectElement; check.value = 'contains'; check.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => setValue(container!.querySelector('input') as HTMLInputElement, 'notes'));
    const addExample = button('Add example')!;
    addExample.focus();
    await act(async () => addExample.click());
    await flush();
    // The form's button is gone once the form closes; focus must not fall to the body.
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent?.trim()).toBe('Add an example');
  });

  it('after Cancel on the add form, focus goes back to "Add an example"', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { do: string };
      if (body.do === 'list') return json({ cases: [] });
      return json({ text: 'Be brief.' });
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root!.render(<CodeSpaceEvals projectRoot="/p" item="agent:notes" copy="project" model={model} />));
    await flush();
    await act(async () => button('Add an example')!.click());
    const cancel = button('Cancel')!;
    cancel.focus();
    await act(async () => cancel.click());
    await flush();
    expect(document.activeElement?.textContent?.trim()).toBe('Add an example');
  });
});

describe('V1-E5 point 2: an example with two or more checks keeps every check when it is edited', () => {
  const twoChecks = { id: 'a409372324b7282f465e', input: 'Find every deprecated symbol', expected: 'Lists each hit', checks: [{ kind: 'contains', text: 'search_text' }, { kind: 'pattern', pattern: 'hit' }] };
  const checkInputs = () => [...container!.querySelectorAll('input')].map((item) => item.value).filter((value) => value !== '');

  it('the edit form shows every check, and saving sends every check back', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { do: string };
      if (body.do === 'list') return json({ cases: [twoChecks] });
      if (body.do === 'edit') return json({ ok: true });
      if (body.do === 'unsaved') return json({ tracked: [], untracked: [] });
      return json({ text: 'Be brief.' });
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root!.render(<CodeSpaceEvals projectRoot="/p" item="skill:search" copy="project" model={model} />));
    await flush();
    await act(async () => button('Edit')!.click());
    expect(checkInputs()).toEqual(['search_text', 'hit']);
    await act(async () => button('Save example')!.click());
    await flush();
    expect(bodiesOf(fetchMock).find((body) => body.do === 'edit')).toMatchObject({ id: 'a409372324b7282f465e', checks: [{ kind: 'contains', text: 'search_text' }, { kind: 'pattern', pattern: 'hit' }] });
  });

  it('a check can be removed and another added while editing, and the save keeps the rest', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { do: string };
      if (body.do === 'list') return json({ cases: [twoChecks] });
      if (body.do === 'edit') return json({ ok: true });
      if (body.do === 'unsaved') return json({ tracked: [], untracked: [] });
      return json({ text: 'Be brief.' });
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root!.render(<CodeSpaceEvals projectRoot="/p" item="skill:search" copy="project" model={model} />));
    await flush();
    await act(async () => button('Edit')!.click());
    await act(async () => (container!.querySelector('[aria-label="Remove check 1"]') as HTMLButtonElement).click());
    expect(checkInputs()).toEqual(['hit']);
    await act(async () => button('Add a check')!.click());
    const added = container!.querySelectorAll('select')[1] as HTMLSelectElement;
    await act(async () => { added.value = 'toolUsed'; added.dispatchEvent(new Event('change', { bubbles: true })); });
    const values = container!.querySelectorAll('input');
    await act(async () => setValue(values[values.length - 1]!, 'search_text'));
    await act(async () => button('Save example')!.click());
    await flush();
    expect(bodiesOf(fetchMock).find((body) => body.do === 'edit')).toMatchObject({ checks: [{ kind: 'pattern', pattern: 'hit' }, { kind: 'toolUsed', tool: 'search_text' }] });
  });
});

describe('V1-E5 point 3: the panel says that both versions run on one model', () => {
  it('names the model both versions run on, and says two models cannot be compared yet', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { do: string };
      if (body.do === 'list') return json({ cases: [{ id: 'c1', input: 'Say hi', expected: 'Hi', checks: [] }] });
      if (body.do === 'unsaved') return json({ tracked: [], untracked: [] });
      return json({ text: 'Be brief.' });
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root!.render(<CodeSpaceEvals projectRoot="/p" item="skill:hello" copy="project" model={model} />));
    await flush();
    expect(container!.textContent).toContain('Both versions run on the model you chose here: free-model.');
    expect(container!.textContent).toContain('Comparing two models is not available yet.');
  });
});
