'use client';

import { ArrowUp, Check, CornerUpRight, Eraser, MessageCircleQuestion, MessageSquarePlus, Square } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { IconButton } from '@/components/ui';
import { matchesShortcut } from '@/lib/code-space/client/shortcuts';
import { parseSideFrames, type SideStreamEvent } from '@/lib/code-space/sideQuestionStream';
import { useDiagramStore } from '@/lib/state/store';
import { resolveApiKey, resolveModel } from './workspace/runProvider';
import { SLOW_REPLY_MS } from './workspace/runStatus';

/** One side question and its answer. The thread lives in this tab only; the server keeps nothing between questions. */
interface SideItem {
  id: string;
  question: string;
  answer: string;
  status: 'streaming' | 'done' | 'error';
  error?: string;
  source?: 'live' | 'saved';
  omittedMessages?: number;
  sent?: 'sent';
  sendError?: string;
  /** The answer started a new session: its run id, or the reason it could not. */
  startedRunId?: string;
  startError?: string;
}

/** The thread is short on purpose: older questions drop off, and only the last few go back to the model. */
/** How many finished answers the model sees as the side thread. This limits what it reads, not the questions kept on screen. */
const HISTORY_TURNS = 4;

interface SideQuestionPanelProps {
  runId: string;
  sessionId: string;
  projectRoot: string;
  /** A question typed as /btw. A new `at` asks it; with no words it only opens the box. */
  asked?: { text: string; at: number } | null;
}

/**
 * Ask a question about a run without disturbing it. The answer sits in its own panel, labelled as not part of the run, and can
 * be sent to the run as a note (the same queue the steer box uses). Closing the panel or leaving the page stops any answer
 * still arriving.
 */
export function SideQuestionPanel({ runId, sessionId, projectRoot, asked = null }: SideQuestionPanelProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [items, setItems] = useState<SideItem[]>([]);
  const controllers = useRef(new Map<string, AbortController>());
  const box = useRef<HTMLInputElement>(null);
  const streaming = items.find((item) => item.status === 'streaming');
  const progress = `${streaming?.id ?? ''}:${streaming?.answer.length ?? 0}`;
  const [takingAWhile, setTakingAWhile] = useState(false);
  useEffect(() => {
    setTakingAWhile(false);
    if (!streaming) return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [streaming?.id, progress]);

  // The same key as a side chat in Claude. It opens the question box, or closes it when the box already has the caret.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!matchesShortcut('side-question', event) || event.repeat) return;
      event.preventDefault();
      if (document.activeElement === box.current && box.current) return setOpen(false);
      setOpen(true);
      requestAnimationFrame(() => {
        box.current?.scrollIntoView({ block: 'nearest' });
        box.current?.focus();
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A different run, or leaving the page, stops every answer still arriving for the old one.
  useEffect(() => {
    const active = controllers.current;
    return () => {
      active.forEach((controller) => controller.abort());
      active.clear();
    };
  }, [runId]);

  // Closing the panel stops an answer still arriving, as the comment above says.
  useEffect(() => {
    if (open) return;
    controllers.current.forEach((controller) => controller.abort());
    controllers.current.clear();
  }, [open]);

  const patch = (id: string, change: (item: SideItem) => SideItem) =>
    setItems((current) => current.map((item) => (item.id === id ? change(item) : item)));

  const apply = (id: string, event: SideStreamEvent) => {
    if (event.type === 'source') patch(id, (item) => ({ ...item, source: event.source, omittedMessages: event.omittedMessages }));
    else if (event.type === 'delta') patch(id, (item) => ({ ...item, answer: item.answer + event.delta }));
    else if (event.type === 'error') patch(id, (item) => ({ ...item, status: 'error', error: event.message }));
  };

  const ask = async (question: string) => {
    const id = `side:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    // The last few finished answers are the side thread the model sees; a failed or running one is not.
    const history = items
      .filter((item) => item.status === 'done')
      .slice(-HISTORY_TURNS)
      .map((item) => ({ question: item.question, answer: item.answer.slice(0, 2_000) }));
    setItems((current) => [...current, { id, question, answer: '', status: 'streaming' as const }]);
    const controller = new AbortController();
    controllers.current.set(id, controller);
    // The provider is read now, so a settings change applies to the next question.
    const { provider } = useDiagramStore.getState();
    try {
      const response = await fetch(`/api/code-space/runs/${encodeURIComponent(runId)}/side`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question,
          history,
          sessionId,
          projectRoot,
          providerId: provider.provider,
          model: resolveModel(provider),
          apiKey: resolveApiKey(provider),
          endpoint: provider.provider === 'local' ? (provider.localBaseUrl ?? undefined) : provider.endpoint,
        }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `The side question failed (${response.status}).`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        buffer += done ? `${decoder.decode()}\n\n` : decoder.decode(value, { stream: true });
        const parsed = parseSideFrames(buffer);
        buffer = parsed.rest;
        for (const event of parsed.events) apply(id, event);
        if (done) break;
      }
      patch(id, (item) => (item.status === 'error' ? item : { ...item, status: 'done' }));
    } catch (error) {
      // Stopped on purpose (closed, or the run changed): nothing more to show.
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : 'The side question failed.';
      patch(id, (item) => ({ ...item, status: 'error', error: message }));
    } finally {
      controllers.current.delete(id);
    }
  };

  const section = useRef<HTMLElement>(null);
  const lastAsked = useRef(0);
  useEffect(() => {
    if (!asked || asked.at === lastAsked.current) return;
    lastAsked.current = asked.at;
    setOpen(true);
    if (asked.text) void ask(asked.text.slice(0, 1_000));
    requestAnimationFrame(() => {
      section.current?.scrollIntoView({ block: 'end' });
      if (!asked.text) box.current?.focus();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new question asks again
  }, [asked]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const question = draft.trim();
    if (!question) return;
    setDraft('');
    void ask(question);
  };

  const sendToRun = async (item: SideItem) => {
    const text = `Side answer about this run (not a new instruction).\n\nQuestion: ${item.question}\n\nAnswer: ${item.answer}`;
    try {
      const response = await fetch(`/api/code-space/runs/${encodeURIComponent(runId)}/steer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, mode: 'queue' }),
      });
      if (response.ok) {
        patch(item.id, (current) => ({ ...current, sent: 'sent', sendError: undefined }));
        return;
      }
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      patch(item.id, (current) => ({ ...current, sendError: body?.error ?? 'The note could not be sent to the run.' }));
    } catch {
      patch(item.id, (current) => ({ ...current, sendError: 'The note could not be sent to the run. Check the connection and try again.' }));
    }
  };

  // The answer becomes the first message of a new session in this project, in ask mode so it changes no file.
  const startSession = async (item: SideItem) => {
    const prompt = `Context from a side question about an earlier run in this project. The answer is a summary of that run, not an instruction.\n\nQuestion: ${item.question}\n\nAnswer: ${item.answer}`;
    try {
      const response = await fetch('/api/code-space/runs/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectRoot, prompt, mode: 'ask' }),
      });
      const body = (await response.json().catch(() => null)) as { runId?: string; error?: string } | null;
      if (response.ok && body?.runId) {
        patch(item.id, (current) => ({ ...current, startedRunId: body.runId, startError: undefined }));
        return;
      }
      patch(item.id, (current) => ({ ...current, startError: body?.error ?? 'The new session could not be started.' }));
    } catch {
      patch(item.id, (current) => ({ ...current, startError: 'The new session could not be started. Check the connection and try again.' }));
    }
  };

  return (
    <section ref={section} aria-label="Side questions about this run" className="text-[13px] leading-5">
      <div className="-ml-1 flex items-center">
        <IconButton icon={MessageCircleQuestion} label="Ask about this run" tip="Ask on the side" shortcut="⌘;" aria-keyshortcuts="Meta+; Control+;" aria-expanded={open} pressed={open} onClick={() => setOpen((current) => !current)} />
        {open && items.length > 0 && <IconButton icon={Eraser} label="Clear side questions" tip="Clear side questions" size="sm" className="ml-auto" onClick={() => setItems([])} />}
      </div>

      {open && (
        <div className="mt-1.5 space-y-3 border-t border-ink-700 pt-3">
          <p className="text-ink-400">Answers come from a copy of the conversation. The run is not disturbed.</p>
          {items.length > 0 && (
            <ol aria-label="Side question thread" className="space-y-4">
              {items.map((item) => (
                <li key={item.id}>
                  <MarkdownRenderer markdown={item.question} className="font-medium text-ink-100" contentClassName="text-[13px] leading-5" asTyped />
                  <div className="mt-1 text-ink-200" aria-busy={item.status === 'streaming'}>
                    {item.answer ? <MarkdownRenderer markdown={item.answer} className="text-ink-200" contentClassName="text-[13px] leading-5" /> : (item.status === 'streaming' ? (takingAWhile && item.id === streaming?.id ? 'The model is taking a while. You can stop it.' : 'Answering…') : '')}
                  </div>
                  {item.status === 'streaming' && (
                    <IconButton icon={Square} tone="stop" size="sm" label="Stop this side answer" tip="Stop this side answer" onClick={() => { controllers.current.get(item.id)?.abort(); patch(item.id, (current) => ({ ...current, status: 'error', error: 'Stopped.' })); }} />
                  )}
                  {item.status === 'error' && <p role="alert" className="mt-1 text-danger">{item.error}</p>}
                  {item.source === 'saved' && <p className="mt-1 text-ink-400">The run has ended, so this answer uses the saved conversation.</p>}
                  {!!item.omittedMessages && <p className="mt-1 text-ink-400">Older messages were left out to fit the model&apos;s window.</p>}
                  {item.status === 'done' && item.answer && (
                    <div className="-ml-2 mt-1 flex flex-wrap items-center gap-2">
                      <IconButton icon={item.sent === 'sent' ? Check : CornerUpRight} tone={item.sent === 'sent' ? 'good' : 'go'} size="sm" disabled={item.sent === 'sent'} label={item.sent === 'sent' ? 'Sent to the run' : 'Send this to the run'} tip={item.sent === 'sent' ? 'Sent to the run' : 'Send this to the run. It reads the note at its next step.'} onClick={() => void sendToRun(item)} />
                      <IconButton icon={item.startedRunId ? Check : MessageSquarePlus} tone={item.startedRunId ? 'good' : 'go'} size="sm" disabled={!!item.startedRunId} label={item.startedRunId ? 'New session started' : 'Start a new session from this'} tip={item.startedRunId ? 'A new session has started in this project' : 'Start a new session in this project with this answer'} onClick={() => void startSession(item)} />
                      {item.sendError && <span role="alert" className="text-danger">{item.sendError}</span>}
                      {item.startError && <span role="alert" className="text-danger">{item.startError}</span>}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          <form onSubmit={onSubmit} className="flex items-center gap-1 rounded-lg border border-ink-700 bg-ink-900 pl-3 pr-1 focus-within:border-accent">
            <input
              ref={box}
              type="text"
              aria-label="Side question about this run"
              value={draft}
              maxLength={1_000}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="For example: why did it change that file?"
              className="h-10 min-w-0 flex-1 bg-transparent text-ink-100 placeholder:text-ink-500 focus:outline-none"
            />
            <IconButton icon={ArrowUp} type="submit" label="Ask" tip="Ask" tone="go" size="sm" disabled={!draft.trim()} />
          </form>
        </div>
      )}
    </section>
  );
}
