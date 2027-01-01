'use client';

import { useEffect, useRef, useState } from 'react';
import { CARD_MAX_HEIGHT_PX, MAX_DRAFT_CHARS, MAX_MESSAGES_PER_SECOND, MAX_NETWORK_HOSTS } from '@/lib/mcpApps/constants';
import { cardDocument } from '@/lib/mcpApps/document';
import { createRateLimiter, errorAnswer, okAnswer, readFrameMessage, type FrameRequest } from '@/lib/mcpApps/messages';
import { claimLive, releaseLive, subscribeLive } from '@/lib/mcpApps/liveCards';

/**
 * An app's view in the chat: a sandboxed frame with no shared origin and no credentials (sandbox="allow-scripts" only).
 * The frame talks to this component only by messages that carry the card's nonce, and each one is checked before use.
 * Anything that needs the person's word (a call that may change something, a new network address) is asked here, outside
 * the frame. Text for the chat goes to the message box through onDraft and is never sent.
 */
export interface AppCardProps {
  /** The server that declared the view, the tool that opened it, and the view's ui:// address. */
  server: string;
  tool: string;
  uri: string;
  /** The tool's text result, passed to the view as data. */
  text?: string;
  /** Sets the message box's text. Never sends it. */
  onDraft?: (text: string) => void;
}

type Status = 'loading' | 'live' | 'parked' | 'stopped' | 'gone' | 'closed' | 'error';
type Ask = { kind: 'call'; name: string; args: Record<string, unknown>; request: number | string } | { kind: 'network'; host: string; request: number | string };

export function AppCard({ server, tool, uri, text, onDraft }: AppCardProps) {
  const [id] = useState(() => `${server}|${uri}|${randomHex()}`);
  const [status, setStatus] = useState<Status>('loading');
  const [srcDoc, setSrcDoc] = useState<string | null>(null);
  const [hosts, setHosts] = useState<string[]>([]);
  // Asks wait in order: a second ask never replaces the first, so no call is left hanging unanswered.
  const [asks, setAsks] = useState<Ask[]>([]);
  const ask = asks[0] ?? null;
  const queueAsk = (next: Ask) => setAsks((items) => [...items, next]);
  const [note, setNote] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);
  const nonce = useRef('');
  const pending = useRef(new Map<string, AbortController>());
  const limiter = useRef(createRateLimiter(MAX_MESSAGES_PER_SECOND));
  // The latest values for the message handler, which is bound once per mount.
  const draft = onDraft ?? ((value: string) => window.dispatchEvent(new CustomEvent('codoptic:draft', { detail: value })));
  const latest = useRef({ hosts, tool, text, draft });
  latest.current = { hosts, tool, text, draft };

  function reply(answer: Record<string, unknown>) {
    // The bridge only accepts messages with this card's nonce. The target is '*' because the frame has no origin to name.
    frame.current?.contentWindow?.postMessage({ ...answer, jsonrpc: '2.0', nonce: nonce.current }, '*');
  }

  async function buildView(allowedHosts: string[]) {
    nonce.current = randomHex();
    const res = await fetch('/api/mcp-apps', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'view', server, uri }) }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { ok?: boolean; html?: string; reason?: string } | null;
    if (!body?.ok || typeof body.html !== 'string') {
      // A view that cannot open gives its live place back at once; opening it again takes a place again.
      releaseLive(id);
      setNote(body?.reason ?? 'Could not load the app view. The text result is kept.');
      setStatus('error');
      return;
    }
    const built = cardDocument(body.html, allowedHosts, nonce.current);
    if (!built.ok) {
      releaseLive(id);
      setNote(built.reason);
      setStatus('error');
      return;
    }
    setSrcDoc(built.srcDoc);
    setStatus('live');
  }

  // Mount: take a live place (the oldest card is parked if there are already three), then read the view.
  useEffect(() => {
    claimLive(id);
    void buildView([]);
    const off = subscribeLive((event) => {
      if (event.id !== id) return;
      stopPending();
      setSrcDoc(null);
      setAsks([]);
      setStatus(event.type === 'evicted' ? 'parked' : 'stopped');
    });
    return () => {
      off();
      releaseLive(id);
      stopPending();
    };
    // Mounted once per card; a new server or address is a new card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Messages from the frame: source, nonce, shape, size and rate are all checked before anything is done.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const parsed = readFrameMessage(event.data, nonce.current);
      if (!parsed.ok) return;
      if (!limiter.current.take(Date.now())) return;
      handle(parsed.request);
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  });

  function stopPending() {
    for (const controller of pending.current.values()) controller.abort();
    pending.current.clear();
  }

  function handle(request: FrameRequest) {
    const { hosts: allowed, tool: currentTool, text: currentText, draft: put } = latest.current;
    if (request.kind === 'initialized') {
      reply({ method: 'ui/notifications/tool-result', params: { name: currentTool, text: currentText ?? '' } });
      return;
    }
    if (request.kind === 'gone') {
      // The frame left its view (it navigated away, so its nonce went with it). The frame is dropped; the text stays.
      setSrcDoc(null);
      setStatus('gone');
      return;
    }
    if (request.kind === 'text') {
      put(request.text.slice(0, MAX_DRAFT_CHARS));
      setNote('Put in the message box. Not sent.');
      return reply(okAnswer(request.id, { placed: true }));
    }
    if (request.kind === 'network') {
      if (allowed.includes(request.host)) return reply(okAnswer(request.id, { allowed: true }));
      if (allowed.length >= MAX_NETWORK_HOSTS) return reply(errorAnswer(request.id, 'Too many addresses for this view.'));
      queueAsk({ kind: 'network', host: request.host, request: request.id });
      return;
    }
    if (request.kind === 'unsupported') return reply(errorAnswer(request.id, `The view cannot use ${request.method} here.`, -32601));
    if (request.kind === 'call') void runCall(request.id, request.name, request.args, false);
  }

  async function runCall(request: number | string, name: string, args: Record<string, unknown>, confirmed: boolean) {
    const controller = new AbortController();
    const key = String(request);
    pending.current.set(key, controller);
    try {
      const res = await fetch('/api/mcp-apps', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'call', server, tool: name, args, confirmed }), signal: controller.signal });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; code?: string; reason?: string; text?: string; isError?: boolean } | null;
      if (body?.ok) reply(okAnswer(request, { content: [{ type: 'text', text: body.text ?? '' }], isError: body.isError === true }));
      else if (body?.code === 'needs_confirmation') queueAsk({ kind: 'call', name, args, request });
      else reply(errorAnswer(request, body?.reason ?? 'The call was refused.'));
    } catch {
      if (!controller.signal.aborted) reply(errorAnswer(request, 'The call failed.'));
    } finally {
      pending.current.delete(key);
    }
  }

  function decide(allow: boolean) {
    if (!ask) return;
    const current = ask;
    setAsks((items) => items.slice(1));
    if (current.kind === 'call') {
      if (!allow) return reply(errorAnswer(current.request, 'The person did not allow this call.'));
      void runCall(current.request, current.name, current.args, true);
      return;
    }
    if (!allow) return reply(errorAnswer(current.request, 'The person did not allow that address.'));
    // A new address is added once: the view is built again with it in its policy. The view reloads, so its state starts again.
    const next = [...hosts, current.host];
    setHosts(next);
    setNote(`Now allowed to reach ${current.host}. The view reloaded.`);
    setStatus('loading');
    void buildView(next);
  }

  function close() {
    releaseLive(id);
    stopPending();
    setSrcDoc(null);
    setAsks([]);
    setStatus('closed');
  }

  function openAgain() {
    claimLive(id);
    setStatus('loading');
    void buildView(hosts);
  }

  const showFrame = (status === 'live' || status === 'loading') && srcDoc !== null;
  const showText = status !== 'live' && status !== 'loading';
  return (
    <section aria-label={`App view from ${server}`} className="my-2 max-w-full rounded border border-ink-700 bg-ink-900 font-sans text-[13px] text-ink-200">
      <div className="flex min-w-0 items-center justify-between gap-2 border-b border-ink-700 px-2 py-1">
        <span className="truncate" title={`${server} · ${tool}`}>
          {server} · {tool}
        </span>
        {status !== 'closed' ? (
          <button type="button" onClick={close} className="ui-target shrink-0 rounded px-2 hover:bg-ink-850" title="Close this app view. The text result stays.">
            Close
          </button>
        ) : null}
      </div>
      {showFrame ? (
        <iframe
          ref={frame}
          title={`App view from ${server}`}
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          style={{ width: '100%', height: CARD_MAX_HEIGHT_PX, maxHeight: CARD_MAX_HEIGHT_PX, border: 0, display: 'block' }}
        />
      ) : null}
      {ask ? (
        <div role="group" aria-label="Needs your answer" className="border-t border-ink-700 px-2 py-2">
          <p>
            {ask.kind === 'call' ? (
              <>
                <strong>{server}</strong> wants to run <code>{ask.name}</code>. It may change something.
              </>
            ) : (
              <>
                This view wants to reach <strong>{ask.host}</strong>.
              </>
            )}
          </p>
          <div className="mt-1 flex gap-2">
            <button type="button" onClick={() => decide(true)} className="ui-target rounded border border-ink-600 px-2 hover:bg-ink-850">
              Allow
            </button>
            <button type="button" onClick={() => decide(false)} className="ui-target rounded border border-ink-600 px-2 hover:bg-ink-850">
              Don&apos;t allow
            </button>
          </div>
        </div>
      ) : null}
      {showText ? (
        <div className="px-2 py-1 text-ink-400">
          {status === 'parked' ? 'Closed to make room for newer app views. ' : status === 'stopped' ? 'Stopped. ' : status === 'gone' ? 'The view moved away and was closed. ' : status === 'error' ? '' : ''}
          {text ? <span className="whitespace-pre-wrap break-words">{text.slice(0, 600)}</span> : null}
          {status === 'parked' || status === 'closed' ? (
            <button type="button" onClick={openAgain} className="ui-target ml-2 rounded px-2 text-accent hover:underline">
              Open again
            </button>
          ) : null}
        </div>
      ) : null}
      {note ? (
        <p role="status" className="px-2 pb-1 text-ink-400">
          {note}
        </p>
      ) : null}
    </section>
  );
}

function randomHex(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
