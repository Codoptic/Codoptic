'use client';

import { Check, Pencil, Send } from 'lucide-react';
import React, { useId, useState } from 'react';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { Button } from '@/components/ui';
import { formatClarificationAnswers } from '@/lib/code-space/clarificationAnswers';
import type { CodeSpaceClarifyingQuestion } from '@/lib/code-space/core';

interface PlanClarificationPanelProps {
  questions: CodeSpaceClarifyingQuestion[];
  answers?: Record<string, string[]>;
  onAnswersChange?: React.Dispatch<React.SetStateAction<Record<string, string[]>>>;
  disabled?: boolean;
  onSubmitAnswers: (prompt: string) => void;
}

export function formatAnswerPrompt(
  questions: CodeSpaceClarifyingQuestion[],
  answers: Record<string, string[]>,
  other: Record<string, string> = {},
): string {
  const all = Object.fromEntries(
    questions.map((question) => {
      const typed = other[question.id]?.trim();
      return [question.id, [...(answers[question.id] ?? []), ...(typed ? [`Other: ${typed}`] : [])]];
    }),
  );
  return formatClarificationAnswers(questions, all);
}

/**
 * The agent's questions, one open at a time. An answered one folds to a line that can be opened again, so several
 * questions stay short on a phone. Nothing is sent until every question has an answer and Send is pressed.
 */
export function PlanClarificationPanel({ questions, answers = {}, onAnswersChange, disabled = false, onSubmitAnswers }: PlanClarificationPanelProps) {
  const [other, setOther] = useState<Record<string, string>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const uid = useId();
  if (!questions.length) return null;

  const isAnswered = (question: CodeSpaceClarifyingQuestion) => (answers[question.id]?.length ?? 0) > 0 || Boolean(other[question.id]?.trim());
  const open = questions.find((question) => question.id === openId) ?? questions.find((question) => !isAnswered(question)) ?? null;
  const left = questions.filter((question) => !isAnswered(question)).length;

  const choose = (question: CodeSpaceClarifyingQuestion, choice: string) => {
    if (disabled || !onAnswersChange) return;
    const existing = answers[question.id] ?? [];
    const selected = existing.includes(choice);
    const next = question.allowMultiple ? (selected ? existing.filter((item) => item !== choice) : [...existing, choice]) : [choice];
    onAnswersChange((current) => ({ ...current, [question.id]: next }));
    if (question.allowMultiple) {
      setOpenId(question.id);
      return;
    }
    // Picking an option replaces a typed answer, and with more to answer the next question opens.
    setOther((current) => ({ ...current, [question.id]: '' }));
    setOpenId(questions.length > 1 ? null : question.id);
  };

  const typeOther = (question: CodeSpaceClarifyingQuestion, text: string) => {
    if (disabled) return;
    setOpenId(question.id);
    setOther((current) => ({ ...current, [question.id]: text }));
    if (!question.allowMultiple && text.trim() && onAnswersChange) onAnswersChange((current) => ({ ...current, [question.id]: [] }));
  };

  return (
    <section data-testid="plan-clarification-panel" aria-label="Questions from the agent" className="rounded-xl border border-warn/60 bg-ink-850 p-3">
      <ol data-testid="plan-clarification-questions" className="space-y-2">
        {questions.map((question, index) => {
          const picked = answers[question.id] ?? [];
          const typed = other[question.id]?.trim();
          if (question !== open) {
            const answered = isAnswered(question);
            return (
              <li key={question.id}>
                <button type="button" disabled={disabled} onClick={() => setOpenId(question.id)} className="ui-row flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-[13px] text-ink-400 hover:text-ink-100">
                  {answered ? <Check size={16} aria-label="Answered" role="img" className="shrink-0 text-accent-cool" /> : <span aria-hidden className="w-4 shrink-0 text-center tabular-nums">{index + 1}</span>}
                  <MarkdownRenderer markdown={question.question} className="min-w-0 flex-1 truncate text-ink-400" contentClassName="text-[13px] leading-5" />
                  {answered && <span className="max-w-[45%] shrink-0 truncate font-medium text-ink-100">{[...picked, ...(typed ? [typed] : [])].join(', ')}</span>}
                  {answered && <Pencil size={14} aria-hidden className="shrink-0" />}
                </button>
              </li>
            );
          }
          const options: NonNullable<CodeSpaceClarifyingQuestion['options']> = question.options?.length ? question.options : question.choices.map((label) => ({ label }));
          return (
            <li key={question.id}>
              <fieldset disabled={disabled} aria-describedby={question.rationale ? `${uid}-${index}-why` : undefined} className="min-w-0">
                <legend className="flex w-full items-baseline gap-2 text-[15px] font-semibold leading-6 text-ink-100">
                  <MarkdownRenderer markdown={question.question} className="min-w-0 flex-1 text-ink-100" contentClassName="text-[15px] leading-6" />
                  {questions.length > 1 && <span className="shrink-0 text-[13px] font-normal tabular-nums text-ink-400">{index + 1} of {questions.length}</span>}
                </legend>
                {question.rationale && <div id={`${uid}-${index}-why`}><MarkdownRenderer markdown={question.rationale} className="mt-0.5 text-ink-400" contentClassName="text-[13px] leading-5" /></div>}
                {question.allowMultiple && <p className="mt-0.5 text-[13px] text-ink-400">Choose any that apply.</p>}
                <div className="mt-2 grid gap-1.5">
                  {options.map((option) => {
                    const selected = picked.includes(option.label);
                    return (
                      <button
                        key={option.label}
                        type="button"
                        role={question.allowMultiple ? 'checkbox' : 'radio'}
                        aria-checked={selected}
                        onClick={() => choose(question, option.label)}
                        className={`flex min-h-11 items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${selected ? 'border-accent bg-accent/15' : 'border-ink-700 bg-ink-900 hover:border-ink-500'}`}
                      >
                        <span aria-hidden className={`mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center border ${question.allowMultiple ? 'rounded' : 'rounded-full'} ${selected ? 'border-accent bg-accent text-on-accent' : 'border-ink-500'}`}>
                          {selected && <Check size={12} strokeWidth={3} />}
                        </span>
                        <span className="min-w-0 break-words text-sm leading-5">
                          <MarkdownRenderer markdown={option.label} className="inline text-ink-100" contentClassName="text-sm leading-5" />
                          {option.recommended && <span className="ml-2 text-[13px] text-accent-cool">Suggested</span>}
                          {option.description && <MarkdownRenderer markdown={option.description} className="text-ink-400" contentClassName="text-[13px] leading-5" />}
                        </span>
                      </button>
                    );
                  })}
                  <input
                    type="text"
                    value={other[question.id] ?? ''}
                    onChange={(event) => typeOther(question, event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing || !typed) return;
                      event.preventDefault();
                      setOpenId(null);
                    }}
                    placeholder="Or type your own answer"
                    aria-label={`Your own answer: ${question.question}`}
                    className="min-h-11 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-ink-100 placeholder:text-ink-500"
                  />
                </div>
              </fieldset>
            </li>
          );
        })}
      </ol>
      <div className="mt-3 flex items-center gap-3">
        <Button icon={Send} tone="go" filled disabled={disabled || left > 0} onClick={() => onSubmitAnswers(formatAnswerPrompt(questions, answers, other))}>
          {questions.length > 1 ? 'Send answers' : 'Send answer'}
        </Button>
        {left > 0 && questions.length > 1 && <span className="text-[13px] text-ink-400">{left} to answer</span>}
      </div>
    </section>
  );
}
