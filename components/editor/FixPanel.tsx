'use client';

import { fixRefusal, fixTarget } from '@/lib/state/fixResult';
import { providerUsesCustomModel } from '@/lib/agent/utils/provider-models';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, MessageCircleQuestion, Plus, Wrench } from 'lucide-react';
import { Button, Field, IconButton, field } from '@/components/ui';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { useDiagramStore } from '@/lib/state/store';
import { ModelRow } from '../settings/ModelRow';
import { AnalysisAnimation } from '../agent/AnalysisAnimation';
import { readAgentStream, readErrorMessage, type AgentStreamEvent } from '../agent/streamEvents';
import { FIX_CLARIFY_STAGES, FIX_APPLY_STAGES } from '@/lib/agent/planning/fixStages';
import type { ClarifyStreamOutput } from '@/lib/util/stream';

type Step = 'prompt' | 'questions' | 'generating' | 'complete';

interface AnswerState {
  selected: Set<string>;
  custom: string;
}

const OTHER_TOKEN = '__other__';

const FIX_PANEL_CACHE_KEY = 'codoptic:fix-panel:v1';

interface PersistedFixState {
  changeDescription: string;
  step: 'prompt' | 'questions' | 'complete';
  clarify: ClarifyStreamOutput | null;
  answers: Record<string, { selected: string[]; custom: string }>;
}

function canUseLocalStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function saveFixState(state: PersistedFixState): void {
  if (!canUseLocalStorage()) return;
  try {
    window.localStorage.setItem(FIX_PANEL_CACHE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors
  }
}

function loadFixState(): PersistedFixState | null {
  if (!canUseLocalStorage()) return null;
  try {
    const raw = window.localStorage.getItem(FIX_PANEL_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PersistedFixState;
  } catch {
    return null;
  }
}

interface Props {
  onFixApplied: () => void;
}

export function FixPanel({ onFixApplied }: Props) {
  const provider = useDiagramStore((s) => s.provider);
  const dsl = useDiagramStore((s) => s.dslText);
  const setDsl = useDiagramStore((s) => s.setDsl);
  const setAgentStage = useDiagramStore((s) => s.setAgentStage);
  const pushLog = useDiagramStore((s) => s.pushAgentLog);
  const startAgent = useDiagramStore((s) => s.startAgent);
  const stopAgent = useDiagramStore((s) => s.stopAgent);
  const agentRunning = useDiagramStore((s) => s.agentRunning);

  const [step, setStep] = useState<Step>('prompt');
  const [changeDescription, setChangeDescription] = useState('');
  const [clarify, setClarify] = useState<ClarifyStreamOutput | null>(null);
  const [answers, setAnswers] = useState<Record<string, AnswerState>>({});
  const [retryNotice, setRetryNotice] = useState<{ stage: string; attempt: number; delayMs: number; reason: string } | null>(null);
  const [counters, setCounters] = useState<Record<string, number>>({});
  const [terminalState, setTerminalState] = useState<{ status: 'failed' | 'cancelled'; message: string } | null>(null);
  const [phaseStages, setPhaseStages] = useState(FIX_APPLY_STAGES);
  const abortRef = useRef<AbortController | null>(null);

  // Restore persisted state on mount
  useEffect(() => {
    const saved = loadFixState();
    if (!saved) return;
    if (saved.changeDescription) setChangeDescription(saved.changeDescription);
    if (saved.step === 'questions' && saved.clarify) {
      setClarify(saved.clarify);
      const restored: Record<string, AnswerState> = {};
      for (const [qid, ans] of Object.entries(saved.answers)) {
        restored[qid] = { selected: new Set(ans.selected), custom: ans.custom };
      }
      setAnswers(restored);
      setStep('questions');
    } else if (saved.step === 'complete') {
      setStep('complete');
    }
  }, []);

  // Persist on every relevant state change
  useEffect(() => {
    if (step === 'generating') return;
    const serializedAnswers: Record<string, { selected: string[]; custom: string }> = {};
    for (const [qid, ans] of Object.entries(answers)) {
      serializedAnswers[qid] = { selected: [...ans.selected], custom: ans.custom };
    }
    saveFixState({
      changeDescription,
      step,
      clarify,
      answers: serializedAnswers,
    });
  }, [changeDescription, step, clarify, answers]);

  const currentModel =
    providerUsesCustomModel(provider.provider)
      ? (provider.customModel ?? '?')
      : provider.model;

  const runClarify = async () => {
    if (!changeDescription.trim()) return;
    const sessionId = `fix-clarify-${Date.now()}`;
    startAgent(sessionId);
    setCounters({});
    setRetryNotice(null);
    setTerminalState(null);
    setClarify(null);
    setAnswers({});
    setPhaseStages(FIX_CLARIFY_STAGES);
    setStep('generating');

    let sawResult = false;
    let sawFailure = false;
    const ac = new AbortController();
    abortRef.current = ac;

    try {
      const res = await fetch('/api/agent/fix-clarify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: provider.provider,
          model: currentModel,
          apiKey: provider.apiKey || undefined,
          endpoint: provider.endpoint || undefined,
          dsl,
          changeDescription: changeDescription.trim(),
        }),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) {
        const message = await readErrorMessage(res);
        sawFailure = true;
        setTerminalState({ status: 'failed', message });
        pushLog({ stage: 'init', level: 'error', message });
        setStep('prompt');
        return;
      }
      await readAgentStream(res.body, (ev) => {
        if (ev.type === 'stage') {
          setAgentStage(ev.stage);
          if (ev.counters) setCounters((c) => ({ ...c, ...ev.counters }));
          if (ev.message) pushLog({ stage: ev.stage, level: 'info', message: `${ev.status}: ${ev.message}` });
        } else if (ev.type === 'retry') {
          setRetryNotice({ stage: ev.stage, attempt: ev.attempt, delayMs: ev.delayMs, reason: ev.reason });
          pushLog({ stage: ev.stage, level: 'warn', message: `retry #${ev.attempt} in ${Math.round(ev.delayMs / 1000)}s — ${ev.reason}` });
        } else if (ev.type === 'log') {
          pushLog({ stage: ev.stage, level: ev.level, message: ev.message });
        } else if (ev.type === 'error') {
          sawFailure = true;
          setTerminalState({ status: 'failed', message: ev.message });
          pushLog({ stage: ev.stage, level: 'error', message: ev.message });
        } else if (ev.type === 'result-clarify') {
          sawResult = true;
          setClarify(ev.output);
          const seeded: Record<string, AnswerState> = {};
          for (const q of ev.output.questions) {
            seeded[q.id] = { selected: new Set(), custom: '' };
          }
          setAnswers(seeded);
          setStep('questions');
        } else if (ev.type === 'done') {
          setAgentStage(null);
        }
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        sawFailure = true;
        setTerminalState({ status: 'cancelled', message: 'Cancelled' });
        pushLog({ stage: 'init', level: 'info', message: 'Cancelled' });
        setStep('prompt');
      } else {
        const message = err instanceof Error ? err.message : String(err);
        sawFailure = true;
        setTerminalState({ status: 'failed', message });
        pushLog({ stage: 'init', level: 'error', message });
        setStep('prompt');
      }
    } finally {
      if (!sawResult && !sawFailure && !ac.signal.aborted) {
        setTerminalState({ status: 'failed', message: 'Clarification ended before questions were produced.' });
        setStep('prompt');
      }
      stopAgent();
      abortRef.current = null;
    }
  };

  const applyFix = async (withAnswers: boolean) => {
    const sessionId = `fix-${Date.now()}`;
    startAgent(sessionId);
    setCounters({});
    setRetryNotice(null);
    setTerminalState(null);
    setPhaseStages(FIX_APPLY_STAGES);
    setStep('generating');

    const compiledAnswers =
      withAnswers && clarify
        ? clarify.questions.map((q) => {
            const ans = answers[q.id] ?? { selected: new Set<string>(), custom: '' };
            return {
              question_id: q.id,
              question: q.question,
              selected_options: [...ans.selected].filter((s) => s !== OTHER_TOKEN),
              custom_text: ans.custom.trim() ? ans.custom.trim() : undefined,
            };
          })
        : [];

    const asked = fixTarget();
    let sawResult = false;
    let sawFailure = false;
    const ac = new AbortController();
    abortRef.current = ac;

    try {
      const res = await fetch('/api/agent/fix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: provider.provider,
          model: currentModel,
          apiKey: provider.apiKey || undefined,
          endpoint: provider.endpoint || undefined,
          dsl,
          changeDescription: changeDescription.trim(),
          intentSummary: clarify?.intent_summary,
          answers: compiledAnswers,
        }),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) {
        const message = await readErrorMessage(res);
        sawFailure = true;
        setTerminalState({ status: 'failed', message });
        pushLog({ stage: 'init', level: 'error', message });
        setStep(withAnswers ? 'questions' : 'prompt');
        return;
      }
      await readAgentStream(res.body, (ev: AgentStreamEvent) => {
        if (ev.type === 'stage') {
          setAgentStage(ev.stage);
          if (ev.counters) setCounters((c) => ({ ...c, ...ev.counters }));
          if (ev.message) pushLog({ stage: ev.stage, level: 'info', message: `${ev.status}: ${ev.message}` });
        } else if (ev.type === 'retry') {
          setRetryNotice({ stage: ev.stage, attempt: ev.attempt, delayMs: ev.delayMs, reason: ev.reason });
          pushLog({ stage: ev.stage, level: 'warn', message: `retry #${ev.attempt} in ${Math.round(ev.delayMs / 1000)}s — ${ev.reason}` });
        } else if (ev.type === 'log') {
          pushLog({ stage: ev.stage, level: ev.level, message: ev.message });
        } else if (ev.type === 'error') {
          sawFailure = true;
          setTerminalState({ status: 'failed', message: ev.message });
          pushLog({ stage: ev.stage, level: 'error', message: ev.message });
        } else if (ev.type === 'result') {
          const refusal = fixRefusal(asked);
          if (refusal) {
            sawFailure = true;
            setTerminalState({ status: 'failed', message: refusal });
            setStep(withAnswers ? 'questions' : 'prompt');
            return;
          }
          sawResult = true;
          setDsl(ev.dsl);
          setStep('complete');
          onFixApplied();
        } else if (ev.type === 'done') {
          setAgentStage(null);
        }
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        sawFailure = true;
        setTerminalState({ status: 'cancelled', message: 'Cancelled' });
        pushLog({ stage: 'init', level: 'info', message: 'Cancelled' });
        setStep(withAnswers ? 'questions' : 'prompt');
      } else {
        const message = err instanceof Error ? err.message : String(err);
        sawFailure = true;
        setTerminalState({ status: 'failed', message });
        pushLog({ stage: 'init', level: 'error', message });
        setStep(withAnswers ? 'questions' : 'prompt');
      }
    } finally {
      if (!sawResult && !sawFailure && !ac.signal.aborted) {
        setTerminalState({ status: 'failed', message: 'Fix ended before a new diagram was produced.' });
        setStep(withAnswers ? 'questions' : 'prompt');
      }
      stopAgent();
      abortRef.current = null;
    }
  };

  const onCancel = () => abortRef.current?.abort();

  const toggleOption = (qid: string, label: string, allowMultiple: boolean) => {
    setAnswers((prev) => {
      const cur = prev[qid] ?? { selected: new Set(), custom: '' };
      const next = new Set(cur.selected);
      if (allowMultiple) {
        if (next.has(label)) next.delete(label);
        else next.add(label);
      } else {
        next.clear();
        next.add(label);
      }
      return { ...prev, [qid]: { ...cur, selected: next } };
    });
  };

  const setCustomText = (qid: string, value: string) => {
    setAnswers((prev) => {
      const cur = prev[qid] ?? { selected: new Set(), custom: '' };
      const nextSelected = new Set(cur.selected);
      if (value.trim()) nextSelected.add(OTHER_TOKEN);
      else nextSelected.delete(OTHER_TOKEN);
      return { ...prev, [qid]: { selected: nextSelected, custom: value } };
    });
  };

  const allAnswered = useMemo(() => {
    if (!clarify) return false;
    return clarify.questions.every((q) => {
      const a = answers[q.id];
      if (!a) return false;
      return a.selected.size > 0;
    });
  }, [clarify, answers]);

  const startOver = () => {
    setStep('prompt');
    setClarify(null);
    setAnswers({});
  };
  const cannotStart = !changeDescription.trim() || agentRunning || !dsl.trim();

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-[13px]">
        {step === 'prompt' && (
          <>
            <Field label="What should change?">
              <textarea value={changeDescription} onChange={(event) => setChangeDescription(event.target.value)} placeholder="For example: add a cache between the API and the database" rows={5} className={`${field} py-2`} />
            </Field>
            {!dsl.trim() && <p className="text-warn">There is no diagram yet. Write or generate one first.</p>}
            <div className="flex flex-wrap gap-2">
              <Button icon={Wrench} tone="go" filled disabled={cannotStart} onClick={() => applyFix(false)}>Change it</Button>
              <Button icon={MessageCircleQuestion} tone="change" disabled={cannotStart} onClick={runClarify}>Ask me first</Button>
            </div>
            <ModelRow />
          </>
        )}

        {step === 'questions' && clarify && (
          <>
            <div className="flex items-start gap-1">
              <IconButton icon={ArrowLeft} label="Back to the description" tip="Back" onClick={startOver} />
              <MarkdownRenderer markdown={clarify.intent_summary} className="min-w-0 flex-1 py-2 text-ink-300" contentClassName="text-sm leading-6" />
            </div>
            {clarify.questions.map((q) => {
              const ans = answers[q.id] ?? { selected: new Set<string>(), custom: '' };
              return (
                <fieldset key={q.id} className="border-t border-ink-700 pt-3">
                  <legend className="sr-only">{q.question}</legend>
                  <MarkdownRenderer markdown={q.question} className="text-sm font-medium text-ink-100" contentClassName="text-sm leading-6" />
                  {q.allow_multiple && <p className="mt-0.5 text-ink-400">Pick any number.</p>}
                  {q.rationale && <MarkdownRenderer markdown={q.rationale} className="mt-0.5 text-ink-400" contentClassName="text-[13px] leading-5" />}
                  <div className="mt-2 space-y-1">
                    {q.options.map((opt) => (
                      <label key={opt.label} className="ui-target flex min-h-10 cursor-pointer items-start gap-2.5 rounded-lg px-3 py-2 hover:bg-ink-850 has-[:checked]:bg-accent/15">
                        <input type={q.allow_multiple ? 'checkbox' : 'radio'} name={q.id} checked={ans.selected.has(opt.label)} onChange={() => toggleOption(q.id, opt.label, q.allow_multiple)} className="mt-0.5 h-4 w-4 shrink-0 accent-[rgb(var(--accent))]" />
                        <span className="min-w-0">
                          <MarkdownRenderer markdown={opt.label} className="text-ink-100" contentClassName="text-sm leading-6" />
                          {opt.description && <MarkdownRenderer markdown={opt.description} className="text-ink-400" contentClassName="text-[13px] leading-5" />}
                        </span>
                      </label>
                    ))}
                    <input aria-label={`Your own answer to: ${q.question}`} value={ans.custom} onChange={(event) => setCustomText(q.id, event.target.value)} placeholder="Or write your own answer" className={field} />
                  </div>
                </fieldset>
              );
            })}
            <div className="flex items-center justify-between gap-3 border-t border-ink-700 pt-3">
              <p className="text-ink-400">{allAnswered ? '' : 'Answer each question to go on.'}</p>
              <Button icon={Wrench} tone="go" filled disabled={!allAnswered || agentRunning} onClick={() => applyFix(true)}>Change it</Button>
            </div>
          </>
        )}

        {step === 'complete' && (
          <>
            <p role="status" className="flex items-center gap-2 text-ink-100"><Check size={16} aria-hidden className="text-accent-cool" />The diagram is changed. Undo brings the old one back.</p>
            <IconButton icon={Plus} label="Another change" tip="Another change" tone="go" onClick={() => { startOver(); setChangeDescription(''); }} />
          </>
        )}
      </div>

      {(agentRunning || terminalState) && (
        <AnalysisAnimation
          retryNotice={retryNotice}
          counters={counters}
          onCancel={onCancel}
          onDismiss={() => setTerminalState(null)}
          terminalState={terminalState}
          stages={phaseStages}
        />
      )}
    </div>
  );
}
