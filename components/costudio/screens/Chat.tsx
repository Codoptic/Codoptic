'use client';

import { ArrowUp, RotateCcw, Square } from 'lucide-react';
import { useState } from 'react';
import type { AgentEvent } from '../api';
import { runTurn, stopTurn, useTurn } from '../client/turns';

interface Line { role: 'you' | 'agent' | 'tool'; text: string; ok?: boolean; retry?: string; settings?: boolean }

/** Adds words to the last agent line, or starts one after a tool line or the person's own line. */
function addText(lines: Line[], delta: string): Line[] {
  const last = lines[lines.length - 1];
  if (last && last.role === 'agent') return [...lines.slice(0, -1), { ...last, text: last.text + delta }];
  return [...lines, { role: 'agent', text: delta }];
}

/** Talks to the film's agent. Its words and each tool line stream in; a change it makes arrives on the film, not in this list. */
export function Chat({ filmId, onTurnDone }: { filmId: string; onTurnDone?: () => void }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState('');
  const turn = useTurn(filmId);

  const run = async (message: string) => {
    setLines((l) => [...l, { role: 'you', text: message }]);
    const onEvent = (e: AgentEvent) => {
      if (e.type === 'text') setLines((l) => addText(l, e.delta));
      if (e.type === 'tool') setLines((l) => [...l, { role: 'tool', text: e.summary, ok: e.ok }]);
      if (e.type === 'done' && e.reason === 'stopped') setLines((l) => [...l, { role: 'agent', text: 'Stopped.' }]);
      if (e.type === 'error') {
        // A busy film and a missing model are not fixed by sending again; every other error keeps the same words for Try again.
        const retry = e.code === 'busy' || e.code === 'no_model' ? undefined : message;
        setLines((l) => [...l, { role: 'agent', text: e.message, retry, settings: e.code === 'no_model' }]);
      }
    };
    await runTurn({ projectId: filmId, message }, onEvent);
    onTurnDone?.();
  };

  const send = () => {
    const message = draft.trim();
    if (!message) return;
    setDraft('');
    void run(message);
  };

  return (
    <section aria-label="Film chat" className="flex h-full min-h-0 flex-col gap-3">
      <ol aria-live="polite" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {lines.length === 0 ? <li className="text-sm text-ink-400">Ask for a change in plain words: “make the first shot calmer”, “add a title to the last shot”.</li> : null}
        {lines.map((l, i) => {
          if (l.role === 'tool') {
            return <li key={i} className="flex items-center gap-2 text-xs text-ink-400"><span aria-hidden className={l.ok ? 'text-accent' : 'text-red-300'}>{l.ok ? '✓' : '!'}</span>{l.text}</li>;
          }
          if (l.role === 'you') {
            return <li key={i} className="ml-auto max-w-[85%] break-words rounded-2xl rounded-br-md bg-ink-800 px-4 py-2 text-sm text-ink-100">{l.text}</li>;
          }
          return (
            <li key={i} className="grid justify-items-start gap-2 whitespace-pre-wrap break-words text-sm text-ink-100">
              <span>{l.text}</span>
              {l.settings ? <a href="/settings#models" className="text-accent underline-offset-2 hover:underline">Open Settings to set up a model</a> : null}
              {l.retry ? (
                <button type="button" data-retry="true" onClick={() => void run(l.retry!)} disabled={turn.running} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-600 px-3 text-xs text-ink-100 disabled:opacity-40 md:min-h-8">
                  <RotateCcw size={14} aria-hidden />Try again
                </button>
              ) : null}
            </li>
          );
        })}
      </ol>
      <form className="flex items-end gap-2 rounded-2xl border border-ink-600 bg-ink-900 p-2 focus-within:border-accent" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <label className="sr-only" htmlFor={`film-chat-${filmId}`}>Ask the film agent</label>
        <textarea
          id={`film-chat-${filmId}`}
          rows={1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
          placeholder="Ask for a change"
          className="max-h-32 min-h-11 flex-1 resize-none bg-transparent px-2 py-2 text-sm text-ink-100 placeholder:text-ink-500 focus:outline-none"
        />
        {turn.running ? (
          <button type="button" aria-label="Stop" onClick={() => stopTurn(filmId)} className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-ink-600 text-ink-100 md:h-9 md:w-9"><Square size={14} aria-hidden /></button>
        ) : (
          <button type="submit" aria-label="Send" disabled={!draft.trim()} className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-accent text-ink-950 disabled:opacity-40 md:h-9 md:w-9"><ArrowUp size={16} aria-hidden /></button>
        )}
      </form>
    </section>
  );
}
