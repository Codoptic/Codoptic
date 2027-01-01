'use client';

import { ArrowUp, RotateCcw, Square } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type UIEvent } from 'react';
import { chatOf, subscribe, type AgentEvent, type ChatLine, type ChatState } from '../api';
import { runTurn, stopTurn, useTurn } from '../client/turns';

/** What this window is still writing: the agent's words, its tool lines, a stop, or an error. The saved chat holds the rest. */
interface Live { role: 'agent' | 'tool'; text: string; ok?: boolean; retry?: string; settings?: boolean }

/** Adds words to the last agent line, or starts one after a tool line. */
function addText(lines: Live[], delta: string): Live[] {
  const last = lines[lines.length - 1];
  if (last && last.role === 'agent' && !last.retry && !last.settings) return [...lines.slice(0, -1), { ...last, text: last.text + delta }];
  return [...lines, { role: 'agent', text: delta }];
}

/** Within this many pixels of the end, the list follows new text. Further up, the person's reading place is kept. */
const AT_END_PX = 24;

const toolRow = (text: string, ok: boolean | undefined) => (
  <div className="flex items-center gap-2 text-xs text-ink-400"><span aria-hidden className={ok === false ? 'text-red-300' : 'text-accent'}>{ok === false ? '!' : '✓'}</span>{text}</div>
);

const retryButton = (onRetry: () => void, disabled: boolean) => (
  <button type="button" data-retry="true" onClick={onRetry} disabled={disabled} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-600 px-3 text-xs text-ink-100 disabled:opacity-40 md:min-h-8">
    <RotateCcw size={14} aria-hidden />Try again
  </button>
);

/** Talks to the film's agent. The saved chat is shown on open and kept up to date; the words of a turn this window runs stream in. */
export function Chat({ filmId, onTurnDone, onRunning }: { filmId: string; onTurnDone?: () => void; /** Told when a turn on this film starts or ends, in any window. */ onRunning?: (running: boolean) => void }) {
  const [saved, setSaved] = useState<ChatLine[]>([]);
  const [remote, setRemote] = useState<{ running: boolean; latest: string | null }>({ running: false, latest: null });
  const [live, setLive] = useState<Live[]>([]);
  const [draft, setDraft] = useState('');
  const turn = useTurn(filmId);
  const list = useRef<HTMLOListElement>(null);
  const atEnd = useRef(true);

  /** Reads the saved chat again. A failed read keeps what is on the screen. */
  const refresh = useCallback(async (): Promise<ChatState | null> => {
    try {
      const state = await chatOf(filmId);
      setSaved(state.lines);
      setRemote({ running: state.running, latest: state.latest });
      return state;
    } catch {
      return null;
    }
  }, [filmId]);

  // The saved chat is read when the film page opens, and again each time the film's stream says it changed.
  useEffect(() => {
    let mounted = true;
    void chatOf(filmId)
      .then((state) => {
        if (!mounted) return;
        setSaved(state.lines);
        setRemote({ running: state.running, latest: state.latest });
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [filmId]);

  // A turn that starts or ends in another window reaches this screen through the film's stream, so the answer appears with no reload.
  useEffect(() => subscribe(filmId, (e) => {
    if (e.type === 'chat') void refresh();
  }), [filmId, refresh]);

  useLayoutEffect(() => {
    const el = list.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  });

  const onScroll = (e: UIEvent<HTMLOListElement>) => {
    const el = e.currentTarget;
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END_PX;
  };

  const run = async (message: string) => {
    const before = saved.filter((l) => l.who === 'agent').length;
    // A second message sent while a turn runs must not wipe that turn's words; its refusal is added below.
    if (!turn.running) setLive([]);
    const onEvent = (e: AgentEvent) => {
      if (e.type === 'saved') void refresh();
      if (e.type === 'text') setLive((l) => addText(l, e.delta));
      if (e.type === 'tool') setLive((l) => [...l, { role: 'tool', text: e.summary, ok: e.ok }]);
      if (e.type === 'done' && e.reason === 'stopped') setLive((l) => [...l, { role: 'agent', text: 'Stopped.' }]);
      if (e.type === 'error') {
        // A busy film and a missing model are not fixed by sending again; every other error keeps the same words for Try again.
        const retry = e.code === 'busy' || e.code === 'no_model' ? undefined : message;
        setLive((l) => [...l, { role: 'agent', text: e.message, retry, settings: e.code === 'no_model' }]);
      }
    };
    await runTurn({ projectId: filmId, message }, onEvent);
    // Once the answer is saved, the saved line replaces what was streamed here; a refusal with nothing saved stays on the screen.
    const state = await refresh();
    if (state && state.lines.filter((l) => l.who === 'agent').length > before) setLive([]);
    onTurnDone?.();
  };

  const send = () => {
    const message = draft.trim();
    if (!message) return;
    setDraft('');
    atEnd.current = true;
    void run(message);
  };

  const stop = () => void stopTurn(filmId).then(() => refresh());

  const running = turn.running || remote.running;
  useEffect(() => onRunning?.(running), [onRunning, running]);
  // A screen reader hears the start and the end of a turn, never each word as it streams.
  const [ran, setRan] = useState(false);
  if (running && !ran) setRan(true);
  const status = running ? 'The agent is working on the film.' : ran ? 'The agent has finished. Its answer is at the end of the chat.' : '';
  const latestTool = [...live].reverse().find((l) => l.role === 'tool')?.text ?? remote.latest;
  const lastPerson = (i: number) => {
    for (let j = i - 1; j >= 0; j--) if (saved[j]!.who === 'person') return saved[j]!.text;
    return undefined;
  };

  return (
    <section aria-label="Film chat" className="flex h-full min-h-0 flex-col gap-3">
      <ol ref={list} onScroll={onScroll} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {saved.length === 0 && live.length === 0 && !running ? <li className="text-sm text-ink-400">Ask for a change in plain words: “make the first shot calmer”, “add a title to the last shot”.</li> : null}
        {saved.map((l, i) => {
          if (l.who === 'person') {
            return <li key={l.id} className="ml-auto max-w-[85%] break-words rounded-2xl rounded-br-md bg-ink-800 px-4 py-2 text-sm text-ink-100">{l.text}</li>;
          }
          const words = l.text.trim();
          const retry = l.end === 'error' ? lastPerson(i) : undefined;
          return (
            <li key={l.id} className="grid justify-items-start gap-2 whitespace-pre-wrap break-words text-sm text-ink-100">
              {(l.tools ?? []).map((t, n) => <div key={n}>{toolRow(t.summary, t.ok)}</div>)}
              {words ? <span>{words}</span> : l.end === 'stopped' ? <span>Stopped.</span> : null}
              {retry !== undefined ? retryButton(() => void run(retry), running) : null}
            </li>
          );
        })}
        {live.map((l, i) => {
          if (l.role === 'tool') return <li key={`live-${i}`}>{toolRow(l.text, l.ok)}</li>;
          return (
            <li key={`live-${i}`} className="grid justify-items-start gap-2 whitespace-pre-wrap break-words text-sm text-ink-100">
              <span>{l.text}</span>
              {l.settings ? <a href="/settings#models" className="text-accent underline-offset-2 hover:underline">Open Settings to set up a model</a> : null}
              {l.retry ? retryButton(() => void run(l.retry!), turn.running) : null}
            </li>
          );
        })}
        {running ? <li className="text-sm text-ink-300">Working on it</li> : null}
        {running && latestTool ? <li>{toolRow(latestTool, true)}</li> : null}
      </ol>
      <p role="status" className="sr-only">{status}</p>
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
        {running ? (
          <button type="button" aria-label="Stop" onClick={stop} className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-ink-600 text-ink-100 md:h-9 md:w-9"><Square size={14} aria-hidden /></button>
        ) : (
          <button type="submit" aria-label="Send" disabled={!draft.trim()} className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-accent text-ink-950 disabled:opacity-40 md:h-9 md:w-9"><ArrowUp size={16} aria-hidden /></button>
        )}
      </form>
    </section>
  );
}
