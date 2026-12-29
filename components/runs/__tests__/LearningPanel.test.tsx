import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LearningPanel } from '../LearningPanel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

// The approval screen shows the exact text that would be stored, with its run and files, and sends one decision per click.

const PROJECT = { id: 'p1', name: 'Demo', rootPath: '/Users/someone/Demo' };
const VIEW = {
  proposals: [
    {
      id: 'prop_1',
      runId: 'run_abc',
      createdAt: 1,
      files: ['scripts/seed.ts'],
      items: [{ id: 'item_1', kind: 'lesson', text: 'The seed script is idempotent.', fingerprint: 'f1' }],
    },
  ],
  lessons: [{ id: 'lesson_1', text: 'Run migrations before seeding.', runId: 'run_old', createdAt: 1, updatedAt: 1 }],
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let calls: Array<{ url: string; method: string; body: unknown }> = [];
let decisionStatus = 200;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  calls = [];
  decisionStatus = 200;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'GET') return json(VIEW);
      return decisionStatus === 200 ? json({ ok: true }) : json({ error: 'That proposal is no longer waiting.' }, decisionStatus);
    }),
  );
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  container = null;
  root = null;
  vi.unstubAllGlobals();
});

async function render(projects = [PROJECT]) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root?.render(<LearningPanel projects={projects} />));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const text = () => container?.textContent ?? '';
const button = (label: string) => Array.from(container?.querySelectorAll('button') ?? []).find((item) => item.getAttribute('aria-label') === label || item.textContent?.trim() === label) as HTMLButtonElement | undefined;

describe('LearningPanel', () => {
  it('shows the exact lesson text with the run and files it came from', async () => {
    await render();
    expect(text()).toContain('The seed script is idempotent.');
    expect(text()).toContain('run_abc');
    expect(text()).toContain('scripts/seed.ts');
    expect(text()).toContain('Run migrations before seeding.');
  });

  it('approves a lesson with one decision for that item', async () => {
    await render();
    await act(async () => button('Approve lesson')?.click());
    const decision = calls.find((call) => call.method === 'POST');
    expect(decision?.url).toBe('/api/code-space/learning/decision');
    expect(decision?.body).toEqual({ rootPath: PROJECT.rootPath, op: 'decide', proposalId: 'prop_1', itemId: 'item_1', decision: 'approve' });
  });

  it('sends the edited text when the person edits then approves', async () => {
    await render();
    await act(async () => button('Edit then approve lesson')?.click());
    const edit = container?.querySelector('textarea[aria-label="Edit the lesson text"]') as HTMLTextAreaElement | null;
    expect(edit?.value).toBe('The seed script is idempotent.');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(edit, 'The seed script is idempotent and quiet.');
      edit!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('Approve the edited lesson')?.click());
    const decision = calls.find((call) => call.method === 'POST');
    expect((decision?.body as { text?: string }).text).toBe('The seed script is idempotent and quiet.');
  });

  it('sends a reject for the item', async () => {
    await render();
    await act(async () => button('Reject lesson')?.click());
    const decision = calls.find((call) => call.method === 'POST');
    expect((decision?.body as { decision?: string }).decision).toBe('reject');
  });

  it('shows a plain reason when the server refuses the decision', async () => {
    decisionStatus = 409;
    await render();
    await act(async () => button('Approve lesson')?.click());
    expect(container?.querySelector('[role="alert"]')?.textContent).toBe('That proposal is no longer waiting.');
  });

  it('renders nothing when no project is open', async () => {
    await render([]);
    expect(container?.innerHTML ?? '').toBe('');
  });

  it('renders lesson text as markdown', async () => {
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url: String(input), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'GET') return json({
        proposals: [{ id: 'prop_1', runId: 'run_abc', createdAt: 1, files: ['scripts/seed.ts'], items: [{ id: 'item_1', kind: 'lesson', text: 'The **seed** script is idempotent.', fingerprint: 'f1' }] }],
        lessons: [{ id: 'lesson_1', text: 'Run `migrate` before seeding.', runId: 'run_old', createdAt: 1, updatedAt: 1 }],
      });
      return json({ ok: true });
    });
    await render();
    expect(container?.querySelector('strong')?.textContent).toBe('seed');
    expect([...container!.querySelectorAll('code')].map((node) => node.textContent)).toContain('migrate');
    expect(text()).not.toContain('**seed**');
  });
});
