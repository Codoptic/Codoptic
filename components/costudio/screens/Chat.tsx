'use client';

import { ArrowUp, Square } from 'lucide-react';
import { useRef, useState } from 'react';
import { agent, type AgentEvent } from '../api';

interface Line { role: 'you' | 'agent'; text: string }

/** Talks to the film's agent. Its words stream in; a change it makes arrives on the film, not in this list. */
export function Chat({ filmId, onTurnDone }: { filmId: string; onTurnDone?: () => void }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const stop = useRef<AbortController | null>(null);

  const send = async () => {
    const message = draft.trim();
    if (!message || busy) return;
    setDraft('');
    setBusy(true);
    setLines((l) => [...l, { role: 'you', text: message }, { role: 'agent', text: '' }]);
    const abort = new AbortController();
    stop.current = abort;
    const onEvent = (e: AgentEvent) => {
      if (e.type === 'text') setLines((l) => l.map((x, i) => (i === l.length - 1 ? { ...x, text: x.text + e.delta } : x)));
      if (e.type === 'error') setLines((l) => [...l, { role: 'agent', text: e.message }]);
    };
    try {
      await agent(filmId, message, `chat-${Date.now().toString(36)}`, onEvent, abort.signal);
    } catch {
      setLines((l) => [...l, { role: 'agent', text: 'The agent could not reply. Check that Codoptic is running on this Mac.' }]);
    } finally {
      stop.current = null;
      setBusy(false);
      onTurnDone?.();
    }
  };

  return (
    <section aria-label="Film chat" className="flex h-full min-h-0 flex-col gap-3">
      <ol aria-live="polite" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {lines.length === 0 ? <li className="text-sm text-ink-400">Ask for a change in plain words: “make the first shot calmer”, “add a title to the last shot”.</li> : null}
        {lines.map((l, i) => (
          <li key={i} className={l.role === 'you' ? 'ml-auto max-w-[85%] break-words rounded-2xl rounded-br-md bg-ink-800 px-4 py-2 text-sm text-ink-100' : 'whitespace-pre-wrap break-words text-sm text-ink-100'}>{l.text}</li>
        ))}
      </ol>
      <form className="flex items-end gap-2 rounded-2xl border border-ink-600 bg-ink-900 p-2 focus-within:border-accent" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <label className="sr-only" htmlFor={`film-chat-${filmId}`}>Ask the film agent</label>
        <textarea
          id={`film-chat-${filmId}`}
          rows={1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
          placeholder="Ask for a change"
          className="max-h-32 min-h-11 flex-1 resize-none bg-transparent px-2 py-2 text-sm text-ink-100 placeholder:text-ink-500 focus:outline-none"
        />
        {busy ? (
          <button type="button" aria-label="Stop" onClick={() => stop.current?.abort()} className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-ink-600 text-ink-100 md:h-9 md:w-9"><Square size={14} aria-hidden /></button>
        ) : (
          <button type="submit" aria-label="Send" disabled={!draft.trim()} className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-accent text-ink-950 disabled:opacity-40 md:h-9 md:w-9"><ArrowUp size={16} aria-hidden /></button>
        )}
      </form>
    </section>
  );
}
