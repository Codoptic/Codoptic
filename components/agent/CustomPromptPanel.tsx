'use client';

import { providerUsesCustomModel } from '@/lib/agent/utils/provider-models';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, BookOpenText } from 'lucide-react';
import { Button, IconButton } from '@/components/ui';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { useDiagramStore, type MultiLayerOutput } from '@/lib/state/store';
import {
  abortGenerationRun,
  beginGenerationRun,
  commitGenerationResult,
  getGenerationRun,
  patchGenerationRun,
  useGenerationRun,
} from '@/lib/state/generationRuntime';
import { AnalysisAnimation } from './AnalysisAnimation';
import { useAppDialogs } from '@/components/shared/useAppDialogs';
import { ModelRow, useModelBlocked } from '@/components/settings/ModelRow';
import { readAgentStream, readErrorMessage, type AgentStreamEvent } from './streamEvents';
import type { ClarifyStreamOutput } from '@/lib/util/stream';
import { extractFallbackName } from '@/lib/code-space/sessionNaming';

type Step = 'prompt' | 'questions' | 'generating';
export type DiagramStyle = 'single' | 'multi-layer';

interface AnswerState {
  selected: Set<string>;
  custom: string;
}

const CLARIFY_STAGES = [
  { id: 'validate', label: 'Validating credentials' },
  { id: 'clarify', label: 'Drafting clarifying questions' },
];

const SINGLE_PLAN_STAGES = [
  { id: 'validate', label: 'Validating credentials' },
  { id: 'plan', label: 'Designing diagram from prompt + answers' },
  { id: 'compile', label: 'Compiling diagram' },
  { id: 'validate-dsl', label: 'Validating syntax' },
];

const INSTRUCTION_STAGE = { id: 'instruction', label: 'Writing the guide' };

const MULTI_PLAN_STAGES = [
  { id: 'validate', label: 'Validating credentials' },
  { id: 'layer-plan', label: 'Planning layer structure' },
  { id: 'overview', label: 'Compiling overview diagram' },
  { id: 'sub-plans', label: 'Generating per-layer diagrams' },
];

const OTHER_TOKEN = '__other__';

const CUSTOM_PROMPT_CACHE_KEY = 'codoptic:custom-prompt:v1';

interface PersistedCustomPromptState {
  prompt: string;
  step: 'prompt' | 'questions';
  diagramStyle: DiagramStyle;
  instructionMode: boolean;
  clarify: ClarifyStreamOutput | null;
  answers: Record<string, { selected: string[]; custom: string }>;
}

function canUseLocalStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function saveCustomPromptState(state: PersistedCustomPromptState): void {
  if (!canUseLocalStorage()) return;
  try {
    window.localStorage.setItem(CUSTOM_PROMPT_CACHE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors
  }
}

function clearCustomPromptState(): void {
  if (!canUseLocalStorage()) return;
  try {
    window.localStorage.removeItem(CUSTOM_PROMPT_CACHE_KEY);
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}

function loadCustomPromptState(): PersistedCustomPromptState | null {
  if (!canUseLocalStorage()) return null;
  try {
    const raw = window.localStorage.getItem(CUSTOM_PROMPT_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PersistedCustomPromptState;
  } catch {
    return null;
  }
}

export function CustomPromptPanel({
  diagramStyle,
  onDiagramStyleChange,
}: {
  diagramStyle: DiagramStyle;
  onDiagramStyleChange: (style: DiagramStyle) => void;
}) {
  const provider = useDiagramStore((s) => s.provider);
  const setMode = useDiagramStore((s) => s.setMode);
  const setMultiLayer = useDiagramStore((s) => s.setMultiLayer);
  const setActiveLayer = useDiagramStore((s) => s.setActiveLayer);
  const setInstructionMarkdown = useDiagramStore((s) => s.setInstructionMarkdown);
  const clearOverrides = useDiagramStore((s) => s.clearOverrides);
  const run = useGenerationRun();
  const plannerRun = run?.kind === 'planner' ? run : null;
  const renameGeneratedProject = useDiagramStore((s) => s.renameGeneratedProject);
  const setAgentStage = useDiagramStore((s) => s.setAgentStage);
  const pushLog = useDiagramStore((s) => s.pushAgentLog);
  const startAgent = useDiagramStore((s) => s.startAgent);
  const stopAgent = useDiagramStore((s) => s.stopAgent);
  const agentRunning = useDiagramStore((s) => s.agentRunning);

  const [step, setStep] = useState<Step>('prompt');
  const [prompt, setPrompt] = useState('');
  const [instructionMode, setInstructionMode] = useState(false);
  const [clarify, setClarify] = useState<ClarifyStreamOutput | null>(null);
  const [answers, setAnswers] = useState<Record<string, AnswerState>>({});
  const [retryNotice, setRetryNotice] = useState<{ stage: string; attempt: number; delayMs: number; reason: string } | null>(null);
  const [counters, setCounters] = useState<Record<string, number>>({});
  const [terminalState, setTerminalState] = useState<{ status: 'failed' | 'cancelled'; message: string } | null>(null);
  const [activeStages, setActiveStages] = useState(CLARIFY_STAGES);
  const [animTitle, setAnimTitle] = useState('Generating questions…');
  const abortRef = useRef<AbortController | null>(null);
  const router = useRouter();
  const { confirm, dialogs } = useAppDialogs();
  const modelBlocked = useModelBlocked();

  // Restore persisted state on mount
  useEffect(() => {
    const saved = loadCustomPromptState();
    if (!saved) return;
    if (saved.prompt) setPrompt(saved.prompt);
    if (saved.diagramStyle) onDiagramStyleChange(saved.diagramStyle);
    if (typeof saved.instructionMode === 'boolean') setInstructionMode(saved.instructionMode);
    if (saved.step === 'questions' && saved.clarify) {
      setClarify(saved.clarify);
      // Rehydrate Set-based answers from serialized arrays
      const restored: Record<string, AnswerState> = {};
      for (const [qid, ans] of Object.entries(saved.answers)) {
        restored[qid] = { selected: new Set(ans.selected), custom: ans.custom };
      }
      setAnswers(restored);
      setStep('questions');
    }
  }, []);

  useEffect(() => {
    if (plannerRun?.status === 'running') setStep('generating');
  }, [plannerRun?.status]);

  // Persist state whenever prompt/step/clarify/answers change
  useEffect(() => {
    if (step === 'generating') return; // don't persist mid-flight state
    const serializedAnswers: Record<string, { selected: string[]; custom: string }> = {};
    for (const [qid, ans] of Object.entries(answers)) {
      serializedAnswers[qid] = { selected: [...ans.selected], custom: ans.custom };
    }
    saveCustomPromptState({
      prompt,
      step: step as 'prompt' | 'questions',
      diagramStyle,
      instructionMode,
      clarify,
      answers: serializedAnswers,
    });
  }, [prompt, step, diagramStyle, instructionMode, clarify, answers]);

  // -------------------------------------------------------------------------
  // Step 1 → Step 2: ask clarifying questions
  // -------------------------------------------------------------------------
  const onAskQuestions = async () => {
    if (!prompt.trim()) return;
    const sessionId = `cp-${Date.now()}`;
    startAgent(sessionId);
    setCounters({});
    setRetryNotice(null);
    setTerminalState(null);
    setClarify(null);
    setAnswers({});
    setActiveStages(CLARIFY_STAGES);
    setAnimTitle('Generating questions…');
    setStep('generating');

    let sawResult = false;
    let sawFailure = false;
    const ac = new AbortController();
    abortRef.current = ac;

    const clarifyUsesCustomModel =
      providerUsesCustomModel(provider.provider);
    const clarifyModel =
      clarifyUsesCustomModel
        ? (provider.customModel ?? provider.model)
        : provider.provider === 'local'
          ? (provider.localModelName ?? '')
          : provider.model;
    const clarifyApiKey =
      provider.provider === 'local'
        ? (provider.localApiKey ?? '')
        : (provider.apiKey || undefined);
    const clarifyEndpoint =
      provider.provider === 'local'
        ? (provider.localBaseUrl ?? undefined)
        : (provider.endpoint || undefined);
    const clarifyTemperature =
      provider.provider === 'local' ? provider.localTemperature : undefined;

    try {
      const res = await fetch('/api/agent/clarify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: provider.provider,
          model: clarifyModel,
          apiKey: clarifyApiKey,
          endpoint: clarifyEndpoint,
          ...(clarifyTemperature !== undefined ? { temperature: clarifyTemperature } : {}),
          prompt,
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
        setTerminalState({ status: 'cancelled', message: 'Stopped. Nothing was saved.' });
        pushLog({ stage: 'init', level: 'info', message: 'Cancelled' });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        sawFailure = true;
        setTerminalState({ status: 'failed', message });
        pushLog({ stage: 'init', level: 'error', message });
      }
      setStep('prompt');
    } finally {
      if (!sawResult && !sawFailure && !ac.signal.aborted) {
        setTerminalState({ status: 'failed', message: 'Clarification ended before questions were produced.' });
        setStep('prompt');
      }
      stopAgent();
      abortRef.current = null;
    }
  };

  // -------------------------------------------------------------------------
  // Step 2 → diagram: generate single or multi-layer
  // -------------------------------------------------------------------------
  const onGenerateDiagram = async () => {
    if (!clarify) return;

    const compiledAnswers = clarify.questions.map((q) => {
      const ans = answers[q.id] ?? { selected: new Set<string>(), custom: '' };
      return {
        question_id: q.id,
        question: q.question,
        selected_options: [...ans.selected].filter((s) => s !== OTHER_TOKEN),
        custom_text: ans.custom.trim() ? ans.custom.trim() : undefined,
      };
    });

    const isMulti = diagramStyle === 'multi-layer';
    const sessionId = `cp2-${Date.now()}`;
    // The answers are used now; a reload must not bring back the questions and make a second diagram.
    clearCustomPromptState();
    startAgent(sessionId);
    setInstructionMarkdown('');
    setCounters({});
    setRetryNotice(null);
    setTerminalState(null);
    setActiveStages([
      ...(isMulti ? MULTI_PLAN_STAGES : SINGLE_PLAN_STAGES),
      ...(instructionMode ? [INSTRUCTION_STAGE] : []),
    ]);
    setAnimTitle(isMulti ? 'Generating multi-layer diagram…' : 'Generating diagram…');
    setStep('generating');

    let sawResult = false;
    let sawFailure = false;
    let commitPromise: Promise<string | null> | null = null;

    const apiEndpoint = isMulti ? '/api/agent/custom-multilayer' : '/api/agent/custom';

    const genUsesCustomModel =
      providerUsesCustomModel(provider.provider);
    const genModel =
      genUsesCustomModel
        ? (provider.customModel ?? provider.model)
        : provider.provider === 'local'
          ? (provider.localModelName ?? '')
          : provider.model;
    const genApiKey =
      provider.provider === 'local'
        ? (provider.localApiKey ?? '')
        : (provider.apiKey || undefined);
    const genEndpoint =
      provider.provider === 'local'
        ? (provider.localBaseUrl ?? undefined)
        : (provider.endpoint || undefined);
    const genTemperature =
      provider.provider === 'local' ? provider.localTemperature : undefined;

    const projectName = extractFallbackName(prompt, 2);
    // The page moves to the diagram only if the person is still here: they may have gone to look at something else meanwhile.
    const startedOn = window.location.pathname;
    const ac = beginGenerationRun({ id: sessionId, kind: 'planner', projectName });
    abortRef.current = ac;

    try {
      const res = await fetch(apiEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: provider.provider,
          model: genModel,
          apiKey: genApiKey,
          endpoint: genEndpoint,
          ...(genTemperature !== undefined ? { temperature: genTemperature } : {}),
          prompt,
          intentSummary: clarify.intent_summary,
          answers: compiledAnswers,
          instructionMode,
        }),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) {
        const message = await readErrorMessage(res);
        sawFailure = true;
        setTerminalState({ status: 'failed', message });
        pushLog({ stage: 'init', level: 'error', message });
        setStep('questions');
        return;
      }
      let createdProjectId: string | null = null;

      await readAgentStream(res.body, (ev: AgentStreamEvent) => {
        if (ev.type === 'stage') {
          setAgentStage(ev.stage);
          if (ev.counters) setCounters((c) => ({ ...c, ...ev.counters }));
          patchGenerationRun({
            stage: ev.stage,
            ...(ev.counters
              ? { counters: { ...(getGenerationRun()?.counters ?? {}), ...ev.counters } }
              : {}),
          });
          if (ev.message) pushLog({ stage: ev.stage, level: 'info', message: `${ev.status}: ${ev.message}` });
        } else if (ev.type === 'retry') {
          setRetryNotice({ stage: ev.stage, attempt: ev.attempt, delayMs: ev.delayMs, reason: ev.reason });
          patchGenerationRun({
            retryNotice: { stage: ev.stage, attempt: ev.attempt, delayMs: ev.delayMs, reason: ev.reason },
          });
          pushLog({ stage: ev.stage, level: 'warn', message: `retry #${ev.attempt} in ${Math.round(ev.delayMs / 1000)}s — ${ev.reason}` });
        } else if (ev.type === 'log') {
          pushLog({ stage: ev.stage, level: ev.level, message: ev.message });
        } else if (ev.type === 'error') {
          sawFailure = true;
          setTerminalState({ status: 'failed', message: ev.message });
          patchGenerationRun({ status: 'failed', terminalState: { status: 'failed', message: ev.message } });
          pushLog({ stage: ev.stage, level: 'error', message: ev.message });
        } else if (ev.type === 'result') {
          sawResult = true;
          const instructionMarkdown = ev.instructionMarkdown ?? '';
          setInstructionMarkdown(instructionMarkdown);
          commitPromise = (async () => {
            const id = await commitGenerationResult({ name: projectName, dsl: ev.dsl, instructionMarkdown });
            setMode('editor');
            if (window.location.pathname === startedOn) router.push('/diagram');
            return id;
          })();
        } else if (ev.type === 'result-multilayer') {
          sawResult = true;
          const instructionMarkdown = ev.instructionMarkdown ?? '';
          setInstructionMarkdown(instructionMarkdown);
          const out = ev.output as MultiLayerOutput;
          setMultiLayer(out);
          clearOverrides();
          setActiveLayer('overview');
          commitPromise = (async () => {
            const id = await commitGenerationResult({
              name: projectName,
              dsl: out.overview.dsl,
              multiLayer: out,
              instructionMarkdown,
            });
            setMode('editor');
            if (window.location.pathname === startedOn) router.push('/diagram');
            return id;
          })();
        } else if (ev.type === 'done') {
          setAgentStage(null);
          patchGenerationRun({ stage: null });
        }
      });

      if (commitPromise) createdProjectId = await commitPromise;

      // The project is saved as soon as the diagram arrives. Naming is a best-effort follow-up
      // so an optional title call cannot block rendering or tab creation.
      if (createdProjectId !== null) {
        try {
          const nameRes = await fetch('/api/code-space/name-session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              query: prompt.slice(0, 100),
              providerId: provider.provider,
              model: genModel,
              apiKey: genApiKey,
              endpoint: genEndpoint,
              mode: 'app-planner',
            }),
            signal: AbortSignal.timeout(8000),
          });
          if (nameRes.ok) {
            const { name } = await nameRes.json() as { name: string };
            if (name) renameGeneratedProject(createdProjectId, name);
          }
        } catch {
          // fallback already set
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        sawFailure = true;
        setTerminalState({ status: 'cancelled', message: 'Stopped. Nothing was saved.' });
        pushLog({ stage: 'init', level: 'info', message: 'Cancelled' });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        sawFailure = true;
        setTerminalState({ status: 'failed', message });
        pushLog({ stage: 'init', level: 'error', message });
      }
      setStep('questions');
    } finally {
      if (!sawResult && !sawFailure && !ac.signal.aborted) {
        setTerminalState({ status: 'failed', message: 'Generation ended before a diagram was produced.' });
        setStep('questions');
      }
      stopAgent();
      abortRef.current = null;
    }
  };

  const onCancel = () => {
    abortRef.current?.abort();
    abortGenerationRun();
  };

  // -------------------------------------------------------------------------
  // Answer helpers
  // -------------------------------------------------------------------------
  // A single-choice question takes one answer: a picked option or the person's own words, never both.
  const toggleOption = (qid: string, label: string, allowMultiple: boolean) => {
    setAnswers((prev) => {
      const cur = prev[qid] ?? { selected: new Set(), custom: '' };
      if (!allowMultiple) return { ...prev, [qid]: { selected: new Set([label]), custom: '' } };
      const next = new Set(cur.selected);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return { ...prev, [qid]: { ...cur, selected: next } };
    });
  };

  const setCustomText = (qid: string, value: string, allowMultiple: boolean) => {
    setAnswers((prev) => {
      const cur = prev[qid] ?? { selected: new Set(), custom: '' };
      const nextSelected = allowMultiple ? new Set(cur.selected) : new Set<string>();
      if (value.trim()) nextSelected.add(OTHER_TOKEN);
      else nextSelected.delete(OTHER_TOKEN);
      return { ...prev, [qid]: { selected: nextSelected, custom: value } };
    });
  };

  const goBackToPrompt = async () => {
    const hasAnswers = Object.values(answers).some((a) => a.selected.size > 0 || a.custom.trim());
    if (hasAnswers && !(await confirm({
      title: 'Go back to the prompt?',
      message: 'Your answers will be cleared.',
      confirmLabel: 'Clear answers',
    }))) return;
    setStep('prompt');
    setClarify(null);
    setAnswers({});
  };

  const allAnswered = useMemo(() => {
    if (!clarify || clarify.questions.length === 0) return false;
    return clarify.questions.every((q) => {
      const a = answers[q.id];
      return a && a.selected.size > 0;
    });
  }, [clarify, answers]);

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------
  return (
    <>
      <div className="space-y-4">
        {/* ---- Step header ---- */}
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-medium text-ink-100">
            {step === 'prompt' && 'Describe the diagram'}
            {step === 'questions' && 'Answer a few questions'}
            {step === 'generating' && 'Working'}
          </h2>
          {step === 'questions' && (
            <IconButton icon={ArrowLeft} label="Back to prompt" tip="Back to prompt" onClick={() => void goBackToPrompt()} />
          )}
        </div>

        {/* ---- Step 1: prompt ---- */}
        {step === 'prompt' && (
          <section className="space-y-4">
            <label className="block text-[13px] text-ink-300" htmlFor="idea-prompt">
              What should the diagram show?
            </label>
            <textarea
              id="idea-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                'e.g. "An onboarding workflow for new hires at a 50-person SaaS company, covering ' +
                'pre-day-1, week 1, and the first 90 days, with handoffs between HR, IT, and the hiring manager."'
              }
              rows={6}
              className="w-full rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-ink-100"
            />
            <p className="text-[13px] text-ink-400">
              Codoptic asks a few questions to pin down scope, then draws the diagram. Any structure works: workflows, org charts, lifecycles, decision trees.
            </p>
            <ModelRow />
            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-accent/15 pt-3">
              <Button
                tone="go"
                filled
                icon={ArrowRight}
                onClick={onAskQuestions}
                disabled={!prompt.trim() || modelBlocked || agentRunning}
              >
                Ask clarifying questions
              </Button>
            </div>
          </section>
        )}

        {/* ---- Step 2: questions ---- */}
        {step === 'questions' && clarify && (
          <div className="space-y-4">
            <div className="rounded-md border border-accent/30 bg-accent/5 px-3 py-2">
              <div className="text-[13px] text-accent">Restated intent</div>
              <MarkdownRenderer markdown={clarify.intent_summary} className="mt-1 text-ink-200" contentClassName="text-sm leading-6" />
            </div>

            {clarify.questions.map((q, idx) => {
              const ans = answers[q.id] ?? { selected: new Set<string>(), custom: '' };
              return (
                <fieldset key={q.id} className="space-y-2 rounded-lg border border-ink-700 bg-ink-850 p-3">
                  <legend className="flex flex-wrap items-baseline gap-2 px-1">
                    <span className="text-[13px] text-ink-400">Question {idx + 1}</span>
                    <MarkdownRenderer markdown={q.question} className="text-ink-100" contentClassName="text-sm leading-6" />
                    {q.allow_multiple && (
                      <span className="rounded-sm border border-ink-700 px-1.5 py-0.5 text-[13px] text-ink-400">
                        choose any
                      </span>
                    )}
                  </legend>
                  {q.rationale && <MarkdownRenderer markdown={q.rationale} className="text-ink-400" contentClassName="text-[13px] leading-5" />}

                  <div className="grid gap-2 sm:grid-cols-2">
                    {/* The suggested option leads, so the one-tap answer is where the eye lands first. */}
                    {[...q.options].sort((a, b) => Number(b.recommended ?? false) - Number(a.recommended ?? false)).map((opt) => {
                      const selected = ans.selected.has(opt.label);
                      return (
                        <button
                          key={opt.label}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => toggleOption(q.id, opt.label, q.allow_multiple)}
                          className={`ui-target min-h-11 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors ${
                            selected ? 'border-accent/60 bg-accent/10' : 'border-ink-700 bg-ink-900 hover:bg-ink-800'
                          }`}
                        >
                          <span className="flex items-center gap-2">
                            <span
                              aria-hidden
                              className={`flex h-4 w-4 shrink-0 items-center justify-center border text-[13px] ${
                                q.allow_multiple ? 'rounded-sm' : 'rounded-full'
                              } ${selected ? 'border-accent bg-accent/30 text-accent' : 'border-ink-600'}`}
                            >
                              {selected ? '✓' : ''}
                            </span>
                            <MarkdownRenderer markdown={opt.label} className="text-ink-100" contentClassName="text-sm leading-6" />
                            {opt.recommended && <span className="ml-auto rounded-sm bg-accent/15 px-1.5 text-[13px] text-accent">Suggested</span>}
                          </span>
                          <MarkdownRenderer markdown={opt.description} className="mt-1 pl-6 text-ink-400" contentClassName="text-[13px] leading-5" />
                        </button>
                      );
                    })}
                  </div>

                  <div className={`space-y-1 rounded-md border bg-ink-900/40 p-2 ${ans.selected.has(OTHER_TOKEN) ? 'border-accent/60' : 'border-dashed border-ink-700'}`}>
                    <label className="block text-[13px] text-ink-300" htmlFor={`other-${q.id}`}>
                      Other, in my own words
                    </label>
                    <input
                      id={`other-${q.id}`}
                      value={ans.custom}
                      onChange={(e) => setCustomText(q.id, e.target.value, q.allow_multiple)}
                      placeholder="Type your answer"
                      className="w-full rounded-md border border-ink-700 bg-ink-900 px-2.5 py-2 text-sm"
                    />
                  </div>
                </fieldset>
              );
            })}

            <div className="space-y-3">
              {/* The guide is its own switch: it sends an explicit flag, and the diagram shape does not depend on it. */}
              <label className="flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  role="switch"
                  checked={instructionMode}
                  className="mt-1 accent-accent"
                  onChange={(e) => setInstructionMode(e.target.checked)}
                />
                <span className="min-w-0">
                  <span className="flex items-center gap-2 text-sm text-ink-100">
                    <BookOpenText size={14} aria-hidden className={instructionMode ? 'text-accent' : 'text-ink-400'} />
                    Also write an instruction guide
                  </span>
                  <span className="mt-1 block text-[13px] leading-5 text-ink-400">
                    A Markdown guide with step-by-step implementation notes, next to the diagram.
                  </span>
                </span>
              </label>
            </div>

            <ModelRow />
            <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t border-accent/20 bg-ink-900/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
              <div className="min-w-0 text-[13px] text-ink-400">
                {allAnswered
                  ? diagramStyle === 'multi-layer'
                    ? 'Ready: an overview plus a diagram per layer.'
                    : 'Ready: one diagram.'
                  : 'Answer every question to continue.'}
              </div>
              <Button tone="go" filled icon={ArrowRight} onClick={onGenerateDiagram} disabled={!allAnswered || modelBlocked || agentRunning}>
                Generate diagram
              </Button>
            </div>
          </div>
        )}
      </div>
      {dialogs}

      {((agentRunning && step === 'generating') || terminalState || plannerRun?.status === 'running' || plannerRun?.terminalState) && (
        <AnalysisAnimation
          retryNotice={retryNotice}
          counters={counters}
          onCancel={onCancel}
          onDismiss={() => {
            setTerminalState(null);
            if (plannerRun) patchGenerationRun({ terminalState: null });
          }}
          terminalState={terminalState ?? plannerRun?.terminalState}
          stages={activeStages}
          title={animTitle}
        />
      )}
    </>
  );
}
