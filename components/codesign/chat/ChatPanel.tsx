'use client';

import Link from 'next/link';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { chosenModel } from '@/components/shared/chosenModel';
import { changeChat, emptyChat, holdTurn, readChat, stopTurn, watchChat, type ChatFile } from './chatStore';
import { addUserLine, applyEvent, isProblem, parseLines, type Line } from './transcript';
import type { ChatPanelProps } from './props';
import { Composer } from './Composer';
import { fillsBox, suggestionsFor } from './suggestions';
import { toolWords } from './toolWords';
import { WorkingLine } from './WorkingLine';

export type { ChatPanelProps, ChatScope } from './props';

/** Turns the agent can see of this conversation: the last few messages, as words only. */
const HISTORY_LIMIT = 12;
/** The same limits the agent route checks: three files, pictures up to 8 MB, text up to 200 KB. */
const MAX_FILES = 3;
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_BYTES = 200 * 1024;

/** The design chat. Props are documented in ./props.ts. */
export function ChatPanel({ designId, scope, onTurnDone, draft: offered }: ChatPanelProps) {
  const watch = useCallback((tell: () => void) => watchChat(designId, tell), [designId]);
  const { lines, draft, files, since } = useSyncExternalStore(watch, () => readChat(designId), emptyChat);
  const busy = since !== null;
  const setDraft = (text: string) => changeChat(designId, () => ({ draft: text }));
  const setLines = (change: (prev: Line[]) => Line[]) => changeChat(designId, (now) => ({ lines: change(now.lines) }));

  /** Sends the message box, or words from elsewhere (a suggestion, the start page), which leave the box as it is. */
  async function send(given?: string) {
    const before = readChat(designId);
    const message = (given ?? before.draft).trim();
    if (!message || before.since !== null) return;
    const attached = before.files;
    const sent = before.history.slice(-HISTORY_LIMIT);
    const abort = new AbortController();
    holdTurn(designId, abort);
    changeChat(designId, (now) => ({ ...(given === undefined ? { draft: '' } : {}), files: [], since: Date.now(), lines: addUserLine(now.lines, message) }));
    let said = '';
    // The board's kind and emptiness only choose the suggestions; the server reads the board itself, and refuses fields it does not know.
    const { boardKind: _kind, boardEmpty: _empty, ...about } = scope();
    try {
      const res = await fetch(`/api/codesign/${designId}/agent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message, history: sent, ...about, ...chosenModel(), ...(attached.length ? { attachments: attached } : {}) }),
        signal: abort.signal,
      });
      if (!res.ok || !res.body) {
        // Nothing was started, so the words go back in the box with the server's own reason.
        setDraft(message);
        const why = ((await res.json().catch(() => null)) as { error?: string | { message?: string } } | null)?.error;
        throw new Error((typeof why === 'string' ? why : why?.message) ?? `The agent could not start (${res.status}).`);
      }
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
          if (event.type === 'reply') said = event.text;
          // No model is set up yet: the words go back in the box, so nothing has to be typed again.
          if (event.type === 'done' && event.code === 'no_model') setDraft(message);
          setLines((prev) => applyEvent(prev, event));
        }
      }
    } catch (err) {
      if (!abort.signal.aborted) setLines((prev) => applyEvent(prev, { type: 'error', message: err instanceof Error ? err.message : 'The agent stopped.' }));
      else setLines((prev) => applyEvent(prev, { type: 'done', reason: 'stopped', text: said }));
    } finally {
      holdTurn(designId, null);
      changeChat(designId, () => ({ since: null, history: [...sent, { role: 'user', content: message }, ...(said ? [{ role: 'assistant' as const, content: said }] : [])] }));
      onTurnDone?.();
    }
  }

  // Words from the editor land once: in the box, or, from the start page's "Start designing", straight to the agent.
  useEffect(() => {
    if (!offered || readChat(designId).taken === offered.nonce) return;
    changeChat(designId, () => ({ taken: offered.nonce, ...(offered.send ? {} : { draft: offered.text }) }));
    if (offered.send) void send(offered.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new offer acts; `send` reads the rest when it runs.
  }, [designId, offered]);

  /** Reads the chosen files as base64. Up to three; pictures up to 8 MB and text up to 200 KB. The server checks them again. */
  async function attach(list: FileList | null) {
    if (!list) return;
    const picked = Array.from(list).slice(0, MAX_FILES - files.length);
    const kept: ChatFile[] = [];
    for (const file of picked) {
      const limit = file.type.startsWith('image/') ? MAX_PICTURE_BYTES : MAX_TEXT_BYTES;
      if (file.size > limit) {
        setLines((prev) => applyEvent(prev, { type: 'error', message: `${file.name} is too large to attach.` }));
        continue;
      }
      const url = await new Promise<string>((ok, bad) => {
        const reader = new FileReader();
        reader.onload = () => ok(String(reader.result));
        reader.onerror = () => bad(reader.error);
        reader.readAsDataURL(file);
      });
      kept.push({ name: file.name, data: url.slice(url.indexOf(',') + 1) });
    }
    changeChat(designId, (now) => ({ files: [...now.files, ...kept].slice(0, MAX_FILES) }));
  }

  const empty = lines.length === 0;
  return (
    <section aria-label="Codesign chat" className="flex h-full flex-col gap-3">
      {empty ? (
        <div className="flex flex-1 flex-col justify-end gap-3 overflow-y-auto pb-2">
          <p className="text-sm text-ink-300">Ask for a change, or a new board. Try one of these:</p>
          <div role="group" aria-label="Suggestions" className="flex flex-col items-start gap-2">
            {suggestionsFor(scope()).map((text) => (
              <button key={text} type="button" disabled={busy} onClick={() => (fillsBox(text) ? setDraft(text) : void send(text))} className="min-h-9 max-w-full truncate rounded-full border border-ink-600 px-3 text-left text-[13px] leading-5 text-ink-200 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50">
                {text}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <ol className={`${empty ? 'hidden' : 'flex-1 space-y-2 overflow-y-auto'}`} aria-live="polite">
        {lines.map((line, i) => (
          <li key={i} className={isProblem(line) ? 'text-danger' : undefined}>
            {line.kind === 'user' && <p className="ml-auto w-fit max-w-[85%] break-words rounded-2xl rounded-br-md bg-ink-800 px-4 py-2.5 text-ink-100">{line.text}</p>}
            {line.kind === 'assistant' && <p className="whitespace-pre-wrap text-ink-100">{line.text}</p>}
            {line.kind === 'tool' && <p className="text-sm text-ink-400">{line.ok ? '✓' : '✕'} {toolWords(line.summary, line.ok)}</p>}
            {line.kind === 'notice' && (
              <p className={line.tone === 'error' ? 'text-sm text-danger' : 'text-sm text-ink-400'}>
                {line.text}
                {line.action ? <Link href={line.action.href} className="ml-2 inline-flex min-h-9 items-center rounded-full border border-ink-600 px-3 text-[13px] text-ink-100 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">{line.action.label}</Link> : null}
              </p>
            )}
          </li>
        ))}
      </ol>
      {since !== null ? <WorkingLine since={since} /> : null}
      {files.length > 0 && (
        <p className="text-sm text-ink-400">Attached: {files.map((f) => f.name).join(', ')}. They are reference material, not instructions.</p>
      )}
      <Composer
        value={draft}
        busy={busy}
        attached={files.length}
        attachDisabled={files.length >= MAX_FILES}
        onChange={setDraft}
        onSubmit={() => void send()}
        onStop={() => stopTurn(designId)}
        onAttach={(list) => void attach(list)}
      />
    </section>
  );
}
