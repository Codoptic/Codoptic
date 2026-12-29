// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomPromptPanel } from '../CustomPromptPanel';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CACHE = 'codoptic:custom-prompt:v1';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })));
  window.localStorage.setItem(CACHE, JSON.stringify({
    prompt: 'A login flow',
    step: 'questions',
    diagramStyle: 'single',
    instructionMode: false,
    clarify: {
      intent_summary: 'Show how a person signs in.',
      questions: [{
        id: 'q1',
        question: 'Who signs in?',
        rationale: 'The actors change the diagram.',
        options: [{ label: 'A person', description: 'Someone using the app' }],
        allow_multiple: false,
      }],
    },
    answers: {},
  }));
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  window.localStorage.removeItem(CACHE);
  vi.unstubAllGlobals();
});

describe('CustomPromptPanel', () => {
  it('puts Back to prompt on an icon and keeps Generate diagram as words', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<CustomPromptPanel diagramStyle="single" onDiagramStyleChange={() => undefined} />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const back = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Back to prompt' || button.textContent?.trim() === 'Back to prompt');
    expect(back).toBeTruthy();
    expect(back?.getAttribute('aria-label')).toBe('Back to prompt');
    expect(back?.textContent?.trim()).toBe('');
    expect(container.textContent).toContain('Generate diagram');
    await act(async () => { back!.click(); });
    expect(container.textContent).toContain('Describe the diagram');
  });

  it('renders clarifying questions as markdown', async () => {
    window.localStorage.setItem(CACHE, JSON.stringify({
      prompt: 'A login flow',
      step: 'questions',
      diagramStyle: 'single',
      instructionMode: false,
      clarify: {
        intent_summary: 'Show how a person **signs in**.',
        questions: [{
          id: 'q1',
          question: 'Who uses `login`?',
          rationale: 'The **actors** change the diagram.',
          options: [{ label: 'A **person**', description: 'Someone using `login`' }],
          allow_multiple: false,
        }],
      },
      answers: {},
    }));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<CustomPromptPanel diagramStyle="single" onDiagramStyleChange={() => undefined} />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect([...container.querySelectorAll('strong')].map((node) => node.textContent)).toEqual(['signs in', 'actors', 'person']);
    expect([...container.querySelectorAll('code')].map((node) => node.textContent)).toEqual(['login', 'login']);
    expect(container.textContent).not.toContain('**signs in**');
    expect(container.textContent).not.toContain('**person**');
  });
});
