'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { addUserLine, applyEvent, isProblem, parseLines, type Line } from './transcript';
import type { ChatPanelProps } from './props';
import { Composer } from './Composer';
import { fillsBox, suggestionsFor } from './suggestions';
import { toolWords } from './toolWords';

export type { ChatPanelProps, ChatScope } from './props';

/** Turns the agent can see of this conversation: the last few messages, as words only. */
const HISTORY_LIMIT = 12;
/** The same limits the agent route checks: three files, pictures up to 8 MB, text up to 200 KB. */
const MAX_FILES = 3;
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_BYTES = 200 * 1024;

/** The design chat. Props are documented in ./props.ts. */
export function ChatPanel({ designId, scope, onTurnDone, draft: offered }: ChatPanelProps) {
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState('');
  const [appliedNonce, setAppliedNonce] = useState<number | null>(null);
  // A new draft request is copied into the box during render (no effect), so it lands on the same frame it arrives.
  if (offered && offered.nonce !== appliedNonce) {
    setAppliedNonce(offered.nonce);
    setDraft(offered.text);
  }
  const [files, setFiles] = useState<Array<{ name: string; data: string }>>([]);
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const history = useRef<Array<{ role: 'user' | 'assistant'; content: string }>>([]);

  /** Sends the message box, or a suggestion the empty chat offers (which leaves the box as it is). */
  async function send(suggested?: string) {
    const message = (suggested ?? draft).trim();
    if (!message || busy) return;
    const attached = files;
    if (suggested === undefined) setDraft('');
    setFiles([]);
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
        body: JSON.stringify({ message, history: sent, ...scope(), ...(attached.length ? { attachments: attached } : {}) }),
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
      history.current = [...sent, { role: 'user', content: message }, ...(said ? [{ role: 'assistant' as const, content: said }] : [])];
      controller.current = null;
      setBusy(false);
      onTurnDone?.();
    }
  }

  /** Reads the chosen files as base64. Up to three; pictures up to 8 MB and text up to 200 KB. The server checks them again. */
  async function attach(list: FileList | null) {
    if (!list) return;
    const picked = Array.from(list).slice(0, MAX_FILES - files.length);
    const kept: Array<{ name: string; data: string }> = [];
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
    setFiles((prev) => [...prev, ...kept]);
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
        onStop={() => controller.current?.abort()}
        onAttach={(list) => void attach(list)}
      />
    </section>
  );
}
