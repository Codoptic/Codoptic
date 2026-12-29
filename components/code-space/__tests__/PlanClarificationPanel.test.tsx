import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlanClarificationPanel } from '../PlanClarificationPanel';
import type { CodeSpaceClarifyingQuestion } from '@/lib/code-space/core';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const questions: CodeSpaceClarifyingQuestion[] = [
  {
    id: 'scope',
    question: 'What scope should the implementation plan optimize for?',
    choices: ['Smallest safe change', 'Production-ready feature pass'],
  },
  {
    id: 'validation',
    question: 'What validation should be treated as the acceptance gate?',
    choices: ['Typecheck and unit tests', 'Full build and browser verification'],
  },
];

function TestHarness(props: Partial<React.ComponentProps<typeof PlanClarificationPanel>> = {}) {
  const [answers, setAnswers] = React.useState<Record<string, string[]>>(props.answers ?? {});
  const onSubmitAnswers = props.onSubmitAnswers ?? vi.fn();
  return (
    <PlanClarificationPanel
      questions={props.questions ?? questions}
      answers={answers}
      onAnswersChange={setAnswers}
      disabled={props.disabled ?? false}
      onSubmitAnswers={onSubmitAnswers}
    />
  );
}

function renderPanel(props: Partial<React.ComponentProps<typeof PlanClarificationPanel>> = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const onSubmitAnswers = props.onSubmitAnswers ?? vi.fn();
  act(() => {
    root?.render(<TestHarness {...props} onSubmitAnswers={onSubmitAnswers} />);
  });
  return { container, onSubmitAnswers };
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('PlanClarificationPanel', () => {
  it('does not render when no MCQ questions are pending', () => {
    const { container } = renderPanel({ questions: [] });

    expect(container.querySelector('[data-testid="plan-clarification-panel"]')).toBeNull();
  });

  it('submits selected MCQ answers in a follow-up prompt', () => {
    const { container, onSubmitAnswers } = renderPanel();
    const pick = (text: string) => act(() => Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes(text))?.click());
    pick('Smallest safe change');
    // The first question folds to its answer and the second one opens.
    expect(container.querySelectorAll('[role="radio"]')).toHaveLength(2);
    expect(container.textContent).toContain('Smallest safe change');
    pick('Full build and browser verification');

    const submit = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Send answers'),
    );
    act(() => {
      submit?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onSubmitAnswers).toHaveBeenCalledWith(expect.stringContaining('Smallest safe change'));
    expect(onSubmitAnswers).toHaveBeenCalledWith(expect.stringContaining('Full build and browser verification'));
  });
});

describe('PlanClarificationPanel free-text answers', () => {
  it('accepts a typed Other answer and sends it with the question', async () => {
    const onSubmitAnswers = vi.fn();
    renderPanel({ onSubmitAnswers });
    const inputs = Array.from(container!.querySelectorAll<HTMLInputElement>('input[type="text"]'));
    expect(inputs).toHaveLength(1);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(inputs[0], 'Only the export path');
      inputs[0]!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => inputs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const choice = Array.from(container!.querySelectorAll('button')).find((button) => button.textContent?.includes('Typecheck and unit tests'))!;
    await act(async () => choice.click());
    const send = Array.from(container!.querySelectorAll('button')).find((button) => button.textContent?.includes('Send answers'))!;
    expect(send.disabled).toBe(false);
    await act(async () => send.click());
    const prompt = onSubmitAnswers.mock.calls[0]![0] as string;
    expect(prompt).toContain('What scope should the implementation plan optimize for?\nAnswer: Other: Only the export path');
    expect(prompt).toContain('Answer: Typecheck and unit tests');
  });
});

describe('PlanClarificationPanel markdown', () => {
  it('renders a question, its reason and its options as markdown', () => {
    const { container } = renderPanel({
      questions: [{
        id: 'q',
        question: 'Which **store**?',
        rationale: 'It is **shared**.',
        choices: ['Redis'],
        options: [{ label: '**Redis**', description: 'Keeps `keys` in memory.' }],
      }],
    });
    expect([...container.querySelectorAll('strong')].map((node) => node.textContent)).toEqual(['store', 'shared', 'Redis']);
    expect(container.querySelector('code')?.textContent).toBe('keys');
    expect(container.textContent).not.toContain('**store**');
  });
});

describe('PlanClarificationPanel suggestions', () => {
  it('marks the option the agent would pick', () => {
    const { container } = renderPanel({ questions: [{ id: 'q', question: 'Which store?', choices: ['SQLite', 'Files'], options: [{ label: 'SQLite', recommended: true }, { label: 'Files' }] }] });
    const [first, second] = Array.from(container.querySelectorAll('[role="radio"]'));
    expect(first!.textContent).toContain('Suggested');
    expect(second!.textContent).not.toContain('Suggested');
  });
});
