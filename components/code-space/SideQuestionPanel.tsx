'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { parseSideFrames, type SideStreamEvent } from '@/lib/code-space/sideQuestionStream';
import { useDiagramStore } from '@/lib/state/store';
import { resolveApiKey, resolveModel } from './workspace/runProvider';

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
}

/** The thread is short on purpose: older questions drop off, and only the last few go back to the model. */
const MAX_ITEMS = 5;

interface SideQuestionPanelProps {
  runId: string;
  sessionId: string;
  projectRoot: string;
}

/**
 * Ask a question about a run without disturbing it. The answer sits in its own panel, labelled as not part of the run, and can
 * be sent to the run as a note (the same queue the steer box uses). Closing the panel or leaving the page stops any answer
 * still arriving.
 */
export function SideQuestionPanel({ runId, sessionId, projectRoot }: SideQuestionPanelProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [items, setItems] = useState<SideItem[]>([]);
  const controllers = useRef(new Map<string, AbortController>());

  // A different run, or leaving the page, stops every answer still arriving for the old one.
  useEffect(() => {
    const active = controllers.current;
    return () => {
      active.forEach((controller) => controller.abort());
      active.clear();
    };
  }, [runId]);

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
      .slice(-MAX_ITEMS + 1)
      .map((item) => ({ question: item.question, answer: item.answer }));
    setItems((current) => [...current, { id, question, answer: '', status: 'streaming' as const }].slice(-MAX_ITEMS));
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
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseSideFrames(buffer);
        buffer = parsed.rest;
        for (const event of parsed.events) apply(id, event);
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

  return (
    <section aria-label="Side questions about this run" className="rounded border border-ink-700 bg-ink-900 p-2 text-[13px] text-ink-100">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="rounded font-semibold text-ink-100 hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          Ask about this run
        </button>
        {open && items.length > 0 && (
          <button
            type="button"
            onClick={() => setItems([])}
            className="rounded text-ink-400 underline underline-offset-2 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          >
            Clear side questions
          </button>
        )}
      </div>

      {open && (
        <div className="mt-2 space-y-2">
          <p className="text-ink-400">
            Answers come from a copy of the conversation. They do not change the run, and the run keeps going.
          </p>
          <form onSubmit={onSubmit} className="flex gap-2">
            <label className="min-w-0 flex-1">
              <span className="sr-only">Side question about this run</span>
              <input
                type="text"
                value={draft}
                maxLength={1_000}
                onChange={(event) => setDraft(event.target.value)}
                placeholder="For example: why did it change that file?"
                className="w-full rounded border border-ink-700 bg-ink-950 px-2 py-1 text-[13px] text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              />
            </label>
            <button
              type="submit"
              disabled={!draft.trim()}
              className="rounded border border-ink-700 px-2 py-1 font-medium text-ink-100 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40"
            >
              Ask
            </button>
          </form>

          {items.length > 0 && (
            <ol aria-label="Side question thread" className="space-y-2">
              {items.map((item) => (
                <li key={item.id} className="rounded border border-accent/30 bg-ink-950 p-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">Side answer, not part of the run</div>
                  <div className="mt-1 text-ink-400">Question: {item.question}</div>
                  <div className="mt-1 whitespace-pre-wrap text-ink-100" aria-busy={item.status === 'streaming'}>
                    {item.answer || (item.status === 'streaming' ? 'Answering…' : '')}
                  </div>
                  {item.status === 'error' && (
                    <div role="alert" className="mt-1 text-accent-warm">
                      {item.error}
                    </div>
                  )}
                  {item.source === 'saved' && (
                    <div className="mt-1 text-ink-400">The run has ended, so this answer uses the saved conversation.</div>
                  )}
                  {!!item.omittedMessages && (
                    <div className="mt-1 text-ink-400">Older messages were left out to fit the model&apos;s window.</div>
                  )}
                  {item.status === 'done' && item.answer && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={item.sent === 'sent'}
                        onClick={() => void sendToRun(item)}
                        title="The run reads this note at its next step. It does not interrupt the run."
                        className="rounded border border-ink-700 px-2 py-1 font-medium text-ink-100 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {item.sent === 'sent' ? 'Sent to the run' : 'Send this to the run'}
                      </button>
                      {item.sendError && (
                        <span role="alert" className="text-accent-warm">
                          {item.sendError}
                        </span>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
