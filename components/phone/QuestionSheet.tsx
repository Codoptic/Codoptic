'use client';

import { Check, ChevronLeft, MessageSquareText, Pencil, Send, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, IconButton } from '@/components/ui';
import type { ActResult, NeedView, QuestionView } from '@/lib/remote/types';
import { send } from './connection';

interface Draft { picks: string[]; text: string; /** Passed over: the agent decides. */ passed?: boolean }
const EMPTY: Draft = { picks: [], text: '' };

const given = (draft: Draft | undefined): boolean => Boolean(draft && (draft.picks.length || draft.text.trim()));
const settled = (draft: Draft | undefined): boolean => given(draft) || draft?.passed === true;
const spoken = (draft: Draft | undefined): string => (draft && given(draft) ? [...draft.picks, ...(draft.text.trim() ? [draft.text.trim()] : [])].join(', ') : 'The agent decides');

const keyOf = (id: string) => `codoptic:phone:answers:${id}`;
/** Answers not sent yet outlive the sheet being closed and the page being reloaded, for as long as the app is open. */
function kept(id: string, questions: QuestionView[]): Record<string, Draft> {
  const fromBefore = Object.fromEntries(questions.filter((question) => question.answer).map((question): [string, Draft] => {
    const labels = question.options.map((option) => option.label);
    const words = question.answer!.filter((item) => !labels.includes(item)).map((item) => item.replace(/^Other: /, '')).join(', ');
    return [question.id, { picks: question.answer!.filter((item) => labels.includes(item)), text: words }];
  }));
  try {
    return { ...fromBefore, ...(JSON.parse(sessionStorage.getItem(keyOf(id)) ?? '{}') as Record<string, Draft>) };
  } catch {
    return fromBefore;
  }
}

/**
 * The agent's questions together, as it asked them. Each has its own tab and can be answered in any order, in the person's own words
 * or left to the agent; nothing goes until they have seen all their answers in one list and send them.
 */
export function QuestionSheet({ need, questions, live, onClose, onDone }: { need: NeedView; questions: QuestionView[]; live: boolean; onClose: () => void; onDone: (result: Extract<ActResult, { ok: true }>) => void }) {
  const [answers, setAnswers] = useState<Record<string, Draft>>(() => kept(need.id, questions));
  const many = questions.length > 1;
  // One past the last question is the list of answers.
  const [at, setAt] = useState(() => Math.max(0, questions.findIndex((question) => !settled(kept(need.id, questions)[question.id]))));
  const [reply, setReply] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  useEffect(() => {
    try {
      sessionStorage.setItem(keyOf(need.id), JSON.stringify(answers));
    } catch {
      // Private browsing may refuse it. The answers are still on the screen.
    }
  }, [answers, need.id]);
  // The next question is read from its start, by eye and by a screen reader.
  useEffect(() => {
    tabs.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
    if (moved.current) top.current?.focus();
    moved.current = true;
  }, [at]);

  const question = questions[at];
  const draft = (question && answers[question.id]) ?? EMPTY;
  const off = !live || busy;
  const set = (next: Draft) => question && setAnswers((now) => ({ ...now, [question.id]: next }));
  /** To the next one without an answer, or to the list when there is none. */
  const onward = (from: number, now: Record<string, Draft>) => {
    const open = [...questions.keys()].map((step) => (from + 1 + step) % questions.length).find((index) => index !== from && !settled(now[questions[index]!.id]));
    setAt(open ?? questions.length);
  };
  const pick = (label: string) => {
    if (!question) return;
    if (question.several) return set({ picks: draft.picks.includes(label) ? draft.picks.filter((item) => item !== label) : [...draft.picks, label], text: draft.text });
    const next = { picks: [label], text: '' };
    set(next);
    // A moment to see the choice taken before the next question comes.
    if (many) setTimeout(() => onward(at, { ...answers, [question.id]: next }), 180);
  };
  const pass = () => {
    if (!question) return;
    const next = { picks: [], text: '', passed: true };
    set(next);
    if (many) onward(at, { ...answers, [question.id]: next });
    else void go({ [question.id]: next });
  };
  const post = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    const result: ActResult = await send('act', body);
    setBusy(false);
    if (!result.ok) return setError(result.said);
    try {
      sessionStorage.removeItem(keyOf(need.id));
    } catch {
      // Nothing was kept.
    }
    onDone(result);
  };
  const go = (now: Record<string, Draft> = answers) => post({ do: 'answers', runId: need.runId, answers: questions.map(({ id }) => ({ questionId: id, picks: now[id]?.picks ?? [], ...(now[id]?.text.trim() ? { text: now[id]!.text.trim() } : {}) })) });

  const actions = reply !== null ? (
    <>
      <IconButton icon={ChevronLeft} label="Back to the questions" tip="Back to the questions" className="!h-11 !w-11" disabled={busy} onClick={() => setReply(null)} />
      <Button icon={Send} tone="go" filled className="flex-[2]" busy={busy} disabled={off || !reply.trim()} onClick={() => void post({ do: 'say', runId: need.runId, text: reply.trim() })}>Send reply</Button>
    </>
  ) : !question ? (
    <Button icon={Send} tone="go" filled className="w-full" busy={busy} disabled={off} onClick={() => void go()}>Send {questions.length} answers</Button>
  ) : (
    <>
      <Button icon={Sparkles} className="flex-1" disabled={many ? busy : off} onClick={pass}>You decide</Button>
      {many
        ? <Button tone="go" filled className="flex-[1.4]" disabled={busy || !settled(answers[question.id])} onClick={() => onward(at, answers)}>{questions.every((item) => item === question || settled(answers[item.id])) ? 'Check answers' : 'Next'}</Button>
        : <Button icon={Send} tone="go" filled className="flex-[1.4]" busy={busy} disabled={off || !given(draft)} onClick={() => void go()}>Send answer</Button>}
    </>
  );

  return (
    <Dialog title={many ? `${questions.length} questions` : 'A question for you'} description={<span className="line-clamp-2">{need.project}: {need.task}</span>} onClose={onClose} actions={<div className="flex w-full gap-3">{actions}</div>}>
      {many && reply === null && (
        <div ref={tabs} role="tablist" aria-label="Questions" className="-mx-5 -mt-1 mb-4 flex gap-2 overflow-x-auto px-5 pb-1 [scrollbar-width:none]">
          {questions.map((item, index) => (
            <Tab key={item.id} on={index === at} done={settled(answers[item.id])} onPress={() => setAt(index)}>{item.header ?? `Question ${index + 1}`}</Tab>
          ))}
          <Tab on={!question} onPress={() => setAt(questions.length)}>Answers</Tab>
        </div>
      )}
      <div className="space-y-4 text-base leading-6">
        {reply !== null ? (
          <label className="block">
            <span className="mb-1.5 block font-medium text-ink-100">Your reply</span>
            <textarea data-autofocus value={reply} onChange={(event) => setReply(event.target.value)} rows={5} maxLength={8_000} className="w-full rounded-xl border border-ink-600 bg-ink-950 px-3.5 py-3 text-base text-ink-100" />
            <span className="mt-1.5 block text-sm leading-5 text-ink-400">Goes instead of the answers. The agent may ask again.</span>
          </label>
        ) : question ? (
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <legend className="contents"><h3 ref={top} tabIndex={-1} className="break-words text-[17px] font-semibold leading-6 text-ink-100">{question.question}</h3></legend>
            {question.why && <p className="text-[15px] leading-[22px] text-ink-300">{question.why}</p>}
            {question.several && <p className="text-sm text-ink-400">Choose any that apply.</p>}
            <div role={question.several ? 'group' : 'radiogroup'} aria-label={question.question} className="space-y-2">
              {question.options.map((option) => {
                const on = draft.picks.includes(option.label);
                return (
                  <button key={option.label} type="button" role={question.several ? 'checkbox' : 'radio'} aria-checked={on} onClick={() => pick(option.label)} className={`flex min-h-14 w-full items-start gap-3 rounded-xl border px-4 py-3 text-left ${on ? 'border-accent bg-accent/10' : 'border-ink-600 active:bg-ink-800'}`}>
                    <span aria-hidden className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center border ${question.several ? 'rounded' : 'rounded-full'} ${on ? 'border-accent bg-accent text-on-accent' : 'border-ink-500'}`}>{on && <Check size={14} strokeWidth={3} />}</span>
                    <span className="min-w-0 flex-1 break-words">
                      <span className="font-semibold text-ink-100">{option.label}</span>
                      {option.recommended && <span className="ml-2 text-[13px] text-accent-cool">Suggested</span>}
                      {option.description && <span className="block text-sm leading-5 text-ink-300">{option.description}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
            <label className="block">
              <span className="sr-only">Your own answer</span>
              <textarea value={draft.text} rows={draft.text.length > 60 ? 4 : 1} maxLength={8_000} placeholder={question.options.length ? 'Or your own answer' : 'Your answer'} onChange={(event) => set({ picks: question.several ? draft.picks : [], text: event.target.value })} className="block min-h-12 w-full rounded-xl border border-ink-600 bg-ink-950 px-3.5 py-3 text-base leading-6 text-ink-100 [field-sizing:content] placeholder:text-ink-400" />
            </label>
          </fieldset>
        ) : (
          <>
            <h3 ref={top} tabIndex={-1} className="text-[17px] font-semibold leading-6 text-ink-100">Your answers</h3>
            <ul className="divide-y divide-ink-700">
              {questions.map((item, index) => (
                <li key={item.id}>
                  <button type="button" onClick={() => setAt(index)} className="flex min-h-14 w-full items-center gap-3 py-3 text-left active:bg-ink-800">
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm leading-5 text-ink-400">{item.question}</span>
                      <span className={`block break-words ${given(answers[item.id]) ? 'font-medium text-ink-100' : 'text-warn'}`}>{spoken(answers[item.id])}</span>
                    </span>
                    <Pencil size={18} aria-label="Change" className="shrink-0 text-ink-400" />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {reply === null && <button type="button" onClick={() => setReply('')} className="inline-flex min-h-11 items-center gap-2 text-[15px] text-accent"><MessageSquareText size={18} aria-hidden />Reply in words instead</button>}
        {!live && <p role="status" className="text-warn">No connection to your Mac. Your answers are kept here until it is back.</p>}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </Dialog>
  );
}

function Tab({ on, done, onPress, children }: { on: boolean; done?: boolean; onPress: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={on} onClick={onPress} className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-medium ${on ? 'border-accent bg-accent/15 text-ink-100' : 'border-ink-600 text-ink-300 active:bg-ink-800'}`}>
      {done && <Check size={16} aria-label="Answered" className="text-accent-cool" />}
      {children}
    </button>
  );
}
