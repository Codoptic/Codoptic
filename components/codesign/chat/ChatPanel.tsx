'use client';

import { useRef, useState } from 'react';
import { addUserLine, applyEvent, isProblem, parseLines, type Line } from './transcript';

export interface ChatScope {
  boardId?: string;
  selectedId?: string;
  /** The design version the person last saw; hand changes since then are told to the agent. */
  lastSeenRevision?: number;
}

export interface ChatPanelProps {
  designId: string;
  /** Read at the moment of each message, so the agent knows what is open and selected now. */
  scope: () => ChatScope;
  /** Called when a turn ends, so the editor can reload the design. */
  onTurnDone?: () => void;
}

/** Turns the agent can see of this conversation: the last few messages, as words only. */
const HISTORY_LIMIT = 12;

export function ChatPanel({ designId, scope, onTurnDone }: ChatPanelProps) {
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const history = useRef<Array<{ role: 'user' | 'assistant'; content: string }>>([]);

  async function send() {
    const message = draft.trim();
    if (!message || busy) return;
    setDraft('');
    setBusy(true);
    setLines((prev) => addUserLine(prev, message));
    const sent = history.current.slice(-HISTORY_LIMIT);
    const abort = new AbortController();
    controller.current = abort;
    let said = '';
    try {
      const res = await fetch(`/api/codesign/${designId}/agent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message, history: sent, ...scope() }),
        signal: abort.signal,
      });
      if (!res.ok || !res.body) throw new Error(`The agent could not start (${res.status}).`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const parsed = parseLines(pending, decoder.decode(value, { stream: true }));
        pending = parsed.rest;
        for (const event of parsed.events) {
          if (event.type === 'text') said += event.delta;
          setLines((prev) => applyEvent(prev, event));
        }
      }
    } catch (err) {
      if (!abort.signal.aborted) setLines((prev) => applyEvent(prev, { type: 'error', message: err instanceof Error ? err.message : 'The agent stopped.' }));
      else setLines((prev) => applyEvent(prev, { type: 'done', reason: 'stopped', text: said }));
    } finally {
      history.current = [...sent, { role: 'user', content: message }, ...(said ? [{ role: 'assistant' as const, content: said }] : [])];
      controller.current = null;
      setBusy(false);
      onTurnDone?.();
    }
  }

  return (
    <section aria-label="Design chat" className="flex h-full flex-col gap-3">
      <ol className="flex-1 space-y-2 overflow-y-auto" aria-live="polite">
        {lines.map((line, i) => (
          <li key={i} className={isProblem(line) ? 'text-red-700' : undefined}>
            {line.kind === 'user' && <p className="font-medium">{line.text}</p>}
            {line.kind === 'assistant' && <p className="whitespace-pre-wrap">{line.text}</p>}
            {line.kind === 'tool' && <p className="text-sm text-neutral-600">{line.ok ? '✓' : '✕'} {line.name}: {line.summary}</p>}
            {line.kind === 'notice' && <p className={line.tone === 'error' ? 'text-sm text-red-700' : 'text-sm text-neutral-600'}>{line.text}</p>}
          </li>
        ))}
      </ol>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <label className="sr-only" htmlFor="codesign-chat-input">Ask the design agent</label>
        <input
          id="codesign-chat-input"
          className="min-w-0 flex-1 rounded border px-3 py-2"
          value={draft}
          maxLength={4000}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Describe a change, or a new board"
          disabled={busy}
        />
        {busy ? (
          <button type="button" className="rounded border px-3 py-2" onClick={() => controller.current?.abort()}>
            Stop
          </button>
        ) : (
          <button type="submit" className="rounded bg-neutral-900 px-3 py-2 text-white" disabled={!draft.trim()}>
            Send
          </button>
        )}
      </form>
    </section>
  );
}
