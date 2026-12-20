import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PermissionRulesPanel } from '../PermissionRulesPanel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const ROOT = '/work/project-1';
const GET_URL = `/api/code-space/permission-rules?rootPath=${encodeURIComponent(ROOT)}`;
const CHANGE_URL = '/api/code-space/permission-rules';
const RULES = {
  allow: ['Bash(git status)'],
  ask: ['edit_file(src/**)'],
  deny: ['Bash(rm -rf:*)'],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function renderPanel(rootPath: string | null) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<PermissionRulesPanel rootPath={rootPath} />);
  });
  return container;
}

function findButton(label: string) {
  return Array.from(container?.querySelectorAll('button') ?? []).find((button) => button.getAttribute('aria-label') === label);
}

function group(name: string) {
  return container?.querySelector(`[role="group"][aria-label="${name}"]`);
}

function setInputValue(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe('PermissionRulesPanel', () => {
  it('is a labelled region that lists the rules from GET grouped under Allow, Ask and Deny', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse({ rules: RULES }));
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderPanel(ROOT);

    expect(rendered.querySelector('[role="region"][aria-label="Permission rules"]')).not.toBeNull();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(GET_URL);
    expect(group('Allow rules')?.textContent).toContain('Bash(git status)');
    expect(group('Ask rules')?.textContent).toContain('edit_file(src/**)');
    expect(group('Deny rules')?.textContent).toContain('Bash(rm -rf:*)');
    expect(findButton('Remove allow rule Bash(git status)')).toBeDefined();
    expect(findButton('Remove deny rule Bash(rm -rf:*)')).toBeDefined();
  });

  it('adds a rule with a POST body of effect and rule, then shows the rules the server returns', async () => {
    const afterAdd = { allow: RULES.allow, ask: [...RULES.ask, 'edit_file(docs/**)'], deny: RULES.deny };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ rules: RULES }))
      .mockResolvedValueOnce(jsonResponse({ rules: afterAdd }));
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderPanel(ROOT);
    const select = rendered.querySelector('select') as HTMLSelectElement;
    const input = rendered.querySelector('input[type="text"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(select, 'ask');
      setInputValue(input, 'edit_file(docs/**)');
    });
    await act(async () => {
      rendered.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    const [addUrl, addInit] = fetchMock.mock.calls[1] ?? [];
    expect(addUrl).toBe(CHANGE_URL);
    expect(addInit).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String((addInit as RequestInit).body))).toEqual({ rootPath: ROOT, effect: 'ask', rule: 'edit_file(docs/**)' });
    expect(group('Ask rules')?.textContent).toContain('edit_file(docs/**)');
  });

  it('removes a rule with a DELETE body of effect and rule and shows the returned list', async () => {
    const afterRemove = { allow: RULES.allow, ask: RULES.ask, deny: [] };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ rules: RULES }))
      .mockResolvedValueOnce(jsonResponse({ rules: afterRemove }));
    vi.stubGlobal('fetch', fetchMock);

    await renderPanel(ROOT);
    await act(async () => {
      findButton('Remove deny rule Bash(rm -rf:*)')?.click();
    });

    const [removeUrl, removeInit] = fetchMock.mock.calls[1] ?? [];
    expect(removeUrl).toBe(CHANGE_URL);
    expect(removeInit).toMatchObject({ method: 'DELETE' });
    expect(JSON.parse(String((removeInit as RequestInit).body))).toEqual({ rootPath: ROOT, effect: 'deny', rule: 'Bash(rm -rf:*)' });
    expect(findButton('Remove deny rule Bash(rm -rf:*)')).toBeUndefined();
    expect(group('Deny rules')?.textContent).toContain('No deny rules');
  });

  it('shows the error text the server returns when a rule is refused', async () => {
    const message = 'That is not a valid permission rule. Use Tool or Tool(specifier).';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ rules: RULES }))
      .mockResolvedValueOnce(jsonResponse({ error: message }, 400));
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderPanel(ROOT);
    const input = rendered.querySelector('input[type="text"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(input, 'not a rule (');
    });
    await act(async () => {
      rendered.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(rendered.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(group('Allow rules')?.textContent).toContain('Bash(git status)');
  });

  it('shows an empty state for each group when there are no rules', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ rules: { allow: [], ask: [], deny: [] } })));

    const rendered = await renderPanel(ROOT);

    expect(rendered.textContent).toContain('No allow rules');
    expect(rendered.textContent).toContain('No ask rules');
    expect(rendered.textContent).toContain('No deny rules');
  });

  it('renders no request and no controls when there is no project', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ rules: RULES }));
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderPanel(null);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(rendered.querySelectorAll('button')).toHaveLength(0);
    expect(rendered.querySelector('input')).toBeNull();
  });
});
