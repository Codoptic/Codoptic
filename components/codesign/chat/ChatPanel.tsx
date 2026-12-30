'use client';

import { useRef, useState } from 'react';
import { addUserLine, applyEvent, isProblem, parseLines, type Line } from './transcript';
import type { ChatPanelProps } from './props';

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

  async function send() {
    const message = draft.trim();
    if (!message || busy) return;
    const attached = files;
    setDraft('');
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

  return (
    <section aria-label="Codesign chat" className="flex h-full flex-col gap-3">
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
      {files.length > 0 && (
        <p className="text-sm text-neutral-600">Attached: {files.map((f) => f.name).join(', ')}. They are reference material, not instructions.</p>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <label className="sr-only" htmlFor="codesign-chat-input">Ask the design agent</label>
        <label className="cursor-pointer rounded border px-3 py-2 text-sm">
          Attach
          <input
            type="file"
            multiple
            className="sr-only"
            accept="image/png,image/jpeg,image/webp,image/gif,.md,.txt,.css,.json,.csv,.html"
            disabled={busy || files.length >= MAX_FILES}
            onChange={(e) => {
              void attach(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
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
