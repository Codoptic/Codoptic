'use client';

import { useEffect, useRef, useState } from 'react';
import { CARD_MAX_HEIGHT_PX, CARD_MIN_HEIGHT_PX, CARD_SIZE_REPORTS_PER_SECOND, CARD_START_HEIGHT_PX, MAX_DRAFT_CHARS, MAX_LIVE_CARDS, MAX_MESSAGES_PER_SECOND, MAX_QUESTIONS_WAITING, MAX_REFUSALS, TEARDOWN_WAIT_MS } from '@/lib/mcpApps/constants';
import { cardDocument } from '@/lib/mcpApps/document';
import { createRateLimiter, errorAnswer, initializeResult, okAnswer, readFrameMessage, settleHeight, themeOfDocument, type FrameRequest } from '@/lib/mcpApps/messages';
import { claimLive, liveOrParked, releaseLive, subscribeLive } from '@/lib/mcpApps/liveCards';
import { readableResult, unframedResult } from '@/lib/mcpApps/cardWords';
import { offerDraft, type DraftUndo } from '@/lib/mcpApps/draftOffer';
import { dropCardLine, setCardLine, subscribeCardTaken } from '@/lib/mcpApps/cardContext';
import { readableArgs } from '@/lib/mcpApps/readableArgs';

/**
 * An app's view in the chat, in the MCP Apps wire format. The frame is sandboxed with allow-scripts only (an opaque origin, no
 * credentials). The host trusts the frame's own window (event.source) and checks the shape, size and rate of each message.
 * Nothing is sent to the view before it says it is initialized. Anything that needs the person's word (a call that may change
 * something, a link) is asked here, outside the frame. Text for the chat is added to the message box and never sent.
 */
/** Takes back the text a card added to the message box. False when the box has changed since, so nothing is taken out. */
export type { DraftUndo } from '@/lib/mcpApps/draftOffer';

export interface AppCardProps {
  /** The server that declared the view, the tool that opened it, and the view's ui:// address. */
  server: string;
  tool: string;
  uri: string;
  /** The tool's text result, and the arguments the tool ran with. Both go to the view as data. */
  text?: string;
  args?: Record<string, unknown>;
  /** Adds text to the message box on a new line. Never sends it. Returns how to take that text back, when the box can do so. */
  onDraft?: (text: string) => DraftUndo | void;
  /** The conversation this card is in: what the view leaves for the model waits there for the next message (cardContext.ts). */
  conversation?: string;
  /** What the run kept for this card (lib/mcpApps/store.ts): the server's key, the page's hash and the whole answer's id. */
  keep?: { key?: string; htmlHash?: string; resultId?: string };
}

type Status = 'loading' | 'live' | 'parked' | 'stopped' | 'gone' | 'closed' | 'error';
type Ask = { kind: 'call'; name: string; args: Record<string, unknown>; request: number | string; askId?: string } | { kind: 'link'; url: string; request: number | string };

export function AppCard({ server, tool, uri, text, args, onDraft, keep, conversation }: AppCardProps) {
  const [id] = useState(() => `${server}|${uri}|${randomHex()}`);
  const [status, setStatus] = useState<Status>('loading');
  const [srcDoc, setSrcDoc] = useState<string | null>(null);
  // Asks wait in order: a second ask never replaces the first, so no call is left hanging unanswered.
  const [asks, setAsks] = useState<Ask[]>([]);
  const ask = asks[0] ?? null;
  // The same list as the latest message sees it.
  const waiting = useRef<Ask[]>([]);
  const putAsks = (items: Ask[]) => {
    waiting.current = items;
    setAsks(items);
  };
  /** The server forgets questions nobody will allow, so they don't count against the app's next ones. */
  const letGo = (items: Ask[]) => {
    const askIds = items.flatMap((item) => (item.kind === 'call' && item.askId ? [item.askId] : []));
    if (askIds.length > 0 && keep?.key) void fetch('/api/mcp-apps', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'dropAsks', key: keep.key, askIds }) }).catch(() => undefined);
  };
  const clearAsks = () => {
    letGo(waiting.current);
    putAsks([]);
  };
  // Times in a row the person said no. After a few, the card's questions are refused for them until they open it again.
  const refusals = useRef(0);
  /** Puts a question to the person, or answers no for them when the card keeps asking. */
  const queueAsk = (next: Ask) => {
    if (refusals.current >= MAX_REFUSALS || waiting.current.length >= MAX_QUESTIONS_WAITING) {
      letGo([next]);
      return reply(errorAnswer(next.request, 'The app has asked too many questions.'));
    }
    putAsks([...waiting.current, next]);
  };
  const [note, setNote] = useState('');
  // Addresses the view declares that the person has not allowed yet. The view opens without them, and one line asks.
  const [netAsk, setNetAsk] = useState<string[]>([]);
  // How to take back the last text the view added to the message box (Undo). Kept until the person undoes it or the card adds more.
  const [added, setAdded] = useState<DraftUndo | null>(null);
  // A line the view gave the model (ui/update-model-context). It is shown, and the person can leave it out.
  const [modelLine, setModelLine] = useState<string | null>(null);
  // The frame's height follows the view's own size report, up to the fixed limit (ui/notifications/size-changed).
  const [height, setHeight] = useState(CARD_START_HEIGHT_PX);
  // The height as the latest effect sees it, the size reports this card is allowed (a few a second), and a shrink held while the
  // pointer is over the card (its frame or its bar): it applies when the pointer leaves.
  const heightNow = useRef(CARD_START_HEIGHT_PX);
  const sizeGate = useRef(createRateLimiter(CARD_SIZE_REPORTS_PER_SECOND));
  const pointerOver = useRef(false);
  const heldHeight = useRef<number | null>(null);
  const applyHeight = (next: number) => {
    heightNow.current = next;
    setHeight(next);
  };
  const frame = useRef<HTMLIFrameElement>(null);
  const ready = useRef(false);
  // The teardown request the host has sent and the view has not answered yet.
  const tearing = useRef<{ id: string; done: () => void } | null>(null);
  // The whole answer of the run, as the server kept it. The view gets it on start; without it, the text result stands.
  const kept = useRef<Record<string, unknown> | null>(null);
  const loads = useRef(0);
  const seenWindow = useRef<Window | null>(null);
  const pending = useRef(new Map<string, AbortController>());
  const limiter = useRef(createRateLimiter(MAX_MESSAGES_PER_SECOND));
  const root = useRef<HTMLElement>(null);
  // Without an onDraft, the text is offered to the nearest chat: the event bubbles from this card to its panel only.
  const label = `${server} · ${tool}`;
  const draft = onDraft ?? ((value: string) => offerDraft(root.current, value));
  const latest = useRef({ tool, text, args, draft });
  latest.current = { tool, text, args, draft };

  /** The frame's origin is opaque, so a message can only be addressed with '*'. Nothing secret is in it: the view gets its own result. */
  function send(message: Record<string, unknown>) {
    frame.current?.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*');
  }
  function reply(answer: Record<string, unknown>) {
    send(answer);
  }

  /**
   * The browser loads a frame again in a new window when the chat moves it, as when its messages are grouped anew. That is the same card
   * starting over, not one that went to another address: a frame that navigates keeps its window.
   */
  function noteWindow() {
    const now = frame.current?.contentWindow ?? null;
    if (now === seenWindow.current) return;
    const moved = seenWindow.current !== null;
    seenWindow.current = now;
    loads.current = 0;
    if (!moved) return;
    ready.current = false;
    stopPending();
    // A question of the card as it was before the move has nobody left to answer.
    clearAsks();
  }

  async function buildView() {
    loads.current = 0;
    refusals.current = 0;
    ready.current = false;
    const res = await fetch('/api/mcp-apps', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'view', uri, key: keep?.key, htmlHash: keep?.htmlHash, resultId: keep?.resultId }) }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { ok?: boolean; html?: string; reason?: string; result?: Record<string, unknown>; network?: { declared: string[]; allowed: string[] } } | null;
    kept.current = body?.result ?? null;
    if (!body?.ok || typeof body.html !== 'string') {
      // A view that cannot open gives its live place back at once; opening it again takes a place again.
      releaseLive(id);
      setNote(body?.reason ?? 'Could not load the app view. The text result is kept.');
      setStatus('error');
      return;
    }
    // Only the addresses the person allowed for this card are reachable (its declared list, checked in network.ts).
    const allowed = body.network?.allowed ?? [];
    setNetAsk((body.network?.declared ?? []).filter((host) => !allowed.includes(host)));
    const built = cardDocument(body.html, allowed);
    if (!built.ok) {
      releaseLive(id);
      setNote(built.reason);
      setStatus('error');
      return;
    }
    // Moved out of the way while it was read (a page load with more cards than places): it stays parked, and its text stays.
    if (liveOrParked(id) === 'parked') {
      setSrcDoc(null);
      setStatus('parked');
      return;
    }
    setSrcDoc(built.srcDoc);
    setStatus('live');
  }

  // Mount: take a live place (the oldest card is parked if there are already three), then read the view.
  useEffect(() => {
    claimLive(id, MAX_LIVE_CARDS, conversation);
    void buildView();
    // Codoptic's theme changes while the card is open: the view is told the new one (after its handshake, as the specification says).
    let told = themeOfDocument(document.documentElement.dataset.theme, window.matchMedia?.('(prefers-color-scheme: dark)').matches === true);
    const themeWatch = new MutationObserver(() => {
      const next = themeOfDocument(document.documentElement.dataset.theme, window.matchMedia?.('(prefers-color-scheme: dark)').matches === true);
      if (next === told) return;
      told = next;
      if (ready.current && frame.current?.contentWindow) send({ method: 'ui/notifications/host-context-changed', params: { theme: next } });
    });
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    // The line this card left goes with the next message: once it has gone, the card stops showing it as waiting.
    const offTaken = subscribeCardTaken((taken, card, back) => {
      if (conversation !== undefined && taken === conversation && card === label) setModelLine(back ?? null);
    });
    const off = subscribeLive((event) => {
      if (event.id !== id) return;
      stopPending();
      void teardown(event.type === 'evicted' ? 'parked' : 'stopped');
    });
    return () => {
      off();
      offTaken();
      themeWatch.disconnect();
      releaseLive(id);
      stopPending();
    };
    // Mounted once per card; a new server or address is a new card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Messages from the frame: source, shape, size and rate are checked before anything is done.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      noteWindow();
      const parsed = readFrameMessage(event.data);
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

  /**
   * The specification's ui/resource-teardown request is sent, and the frame is taken away when the view answers it or after
   * TEARDOWN_WAIT_MS, whichever is first. The status changes then, so the frame stays up while the view cleans up.
   */
  function teardown(next: Status, wait = true): Promise<void> {
    ready.current = false;
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (tearing.current?.done === finish) tearing.current = null;
        setSrcDoc(null);
        clearAsks();
        setStatus(next);
        resolve();
      };
      const timer = setTimeout(finish, wait ? TEARDOWN_WAIT_MS : 0);
      if (!wait || !frame.current?.contentWindow) return finish();
      const id = `teardown-${randomHex().slice(0, 12)}`;
      tearing.current = { id, done: finish };
      send({ id, method: 'ui/resource-teardown', params: { reason: next === 'parked' ? 'The card was moved out of the way.' : 'The card was closed.' } });
    });
  }

  function handle(request: FrameRequest) {
    const { text: currentText, args: currentArgs, draft: put } = latest.current;
    if (request.kind === 'initialize') {
      // Codoptic's own theme (the document's data-theme), else the system's: the card is told the one the person sees.
      const dark = themeOfDocument(document.documentElement.dataset.theme, window.matchMedia?.('(prefers-color-scheme: dark)').matches === true) === 'dark';
      const hover = typeof window !== 'undefined' && window.matchMedia?.('(hover: hover)').matches === true;
      return reply(
        okAnswer(
          request.id,
          initializeResult({
            dark,
            locale: navigator.language || 'en',
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            touch: navigator.maxTouchPoints > 0,
            hover,
            maxHeight: CARD_MAX_HEIGHT_PX,
          }),
        ),
      );
    }
    if (request.kind === 'initialized') {
      if (ready.current) return;
      ready.current = true;
      // The specification's order: the arguments first, then the whole result.
      send({ method: 'ui/notifications/tool-input', params: { arguments: currentArgs ?? {} } });
      // The whole answer when the run kept it (content, structuredContent, _meta, isError); else its text.
      send({ method: 'ui/notifications/tool-result', params: kept.current ?? { content: [{ type: 'text', text: unframedResult(currentText ?? '') }], isError: false } });
      return;
    }
    if (request.kind === 'response') {
      // The answer to the teardown request, if it is the one this host sent: the frame can go now.
      if (tearing.current && String(request.id) === tearing.current.id) tearing.current.done();
      return;
    }
    if (request.kind === 'size') {
      // The view's own height, kept between the start height and the fixed limit.
      if (!sizeGate.current.take(Date.now())) return;
      const { apply, hold } = settleHeight(heightNow.current, request.height, { min: CARD_MIN_HEIGHT_PX, max: CARD_MAX_HEIGHT_PX, hovering: pointerOver.current });
      heldHeight.current = hold;
      if (apply !== null) applyHeight(apply);
      return;
    }
    if (request.kind === 'ping') return reply(okAnswer(request.id, {}));
    if (request.kind === 'displayMode') return reply(okAnswer(request.id, { mode: 'inline' }));
    if (request.kind === 'unsupported') {
      if (request.id !== null) reply(errorAnswer(request.id, `This host does not support ${request.method}.`, -32601));
      return;
    }
    // Every request below needs the handshake first. Nothing is done for a view that has not initialized.
    if (!ready.current) {
      if (request.id !== undefined) reply(errorAnswer(request.id, 'The view has not initialized yet.'));
      return;
    }
    if (request.kind === 'call') return void runCall(request.id, request.name, request.args);
    if (request.kind === 'message') {
      const undo = put(request.text.slice(0, MAX_DRAFT_CHARS));
      setAdded(() => undo ?? null);
      setNote('Added to the message box on a new line. Not sent.');
      return reply(okAnswer(request.id, {}));
    }
    if (request.kind === 'context') {
      // Each new line replaces the last one; it waits for the next message and is never sent by the card.
      const line = request.text.slice(0, MAX_DRAFT_CHARS);
      // A card in a past conversation has no message box: its line goes nowhere, so nothing says it waits.
      if (conversation !== undefined) {
        setModelLine(line || null);
        setCardLine(conversation, label, line);
      }
      return reply(okAnswer(request.id, {}));
    }
    if (request.kind === 'link') {
      let url: URL | null = null;
      try {
        url = new URL(request.url);
      } catch {
        url = null;
      }
      if (!url || url.protocol !== 'https:') return reply(errorAnswer(request.id, 'Only secure (https) links can be opened.'));
      queueAsk({ kind: 'link', url: url.href, request: request.id });
    }
  }

  async function runCall(request: number | string, name: string, callArgs: Record<string, unknown>, askId?: string) {
    const controller = new AbortController();
    const key = String(request);
    pending.current.set(key, controller);
    try {
      const res = await fetch('/api/mcp-apps', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'call', key: keep?.key, tool: name, args: callArgs, askId, runId: keep?.resultId }), signal: controller.signal });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; code?: string; reason?: string; text?: string; isError?: boolean; askId?: string; result?: Record<string, unknown> } | null;
      if (body?.ok) reply(okAnswer(request, body.result ?? { content: [{ type: 'text', text: body.text ?? '' }], isError: body.isError === true }));
      else if (body?.code === 'needs_confirmation' && body.askId) queueAsk({ kind: 'call', name, args: callArgs, request, askId: body.askId });
      else reply(errorAnswer(request, body?.reason ?? 'The call was refused.'));
    } catch {
      if (!controller.signal.aborted) reply(errorAnswer(request, 'Codoptic did not answer. Try again in a moment.'));
    } finally {
      pending.current.delete(key);
    }
  }

  /** The person's word for the declared addresses: they are kept for this app, and the view opens again with them. */
  async function allowNetwork() {
    const hosts = netAsk;
    const res = await fetch('/api/mcp-apps', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'allowNetwork', key: keep?.key ?? '', uri, htmlHash: keep?.htmlHash, hosts }) }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { ok?: boolean; reason?: string } | null;
    if (!body?.ok) {
      setNote(body?.reason ?? 'The addresses could not be allowed.');
      return;
    }
    setNetAsk([]);
    void buildView();
  }

  function decide(allow: boolean) {
    if (!ask) return;
    const current = ask;
    if (!allow) letGo([current]);
    putAsks(waiting.current.slice(1));
    refusals.current = allow ? 0 : refusals.current + 1;
    if (refusals.current >= MAX_REFUSALS) {
      // The ones still waiting get the same answer: the person has said it often enough.
      for (const left of waiting.current) reply(errorAnswer(left.request, 'The person did not allow this.'));
      clearAsks();
      setNote('This app kept asking, so its questions are refused now. Close it and open it again to let it ask.');
    }
    if (current.kind === 'call') {
      if (!allow) return reply(errorAnswer(current.request, 'The person did not allow this call.'));
      // The call that runs is the exact one shown in the ask: the same name and the same arguments.
      void runCall(current.request, current.name, current.args, current.askId);
      return;
    }
    if (!allow) return reply(errorAnswer(current.request, 'The person did not open that link.'));
    window.open(current.url, '_blank', 'noopener,noreferrer');
    reply(okAnswer(current.request, {}));
  }

  function undoDraft() {
    const take = added;
    setAdded(null);
    if (!take) return;
    setNote(take() ? 'Taken out of the message box.' : 'The message box changed after that, so the text stays there.');
  }

  function close() {
    releaseLive(id);
    stopPending();
    void teardown('closed');
  }

  function openAgain() {
    claimLive(id, MAX_LIVE_CARDS, conversation);
    setStatus('loading');
    void buildView();
  }

  const showFrame = (status === 'live' || status === 'loading') && srcDoc !== null;
  const showText = status !== 'live' && status !== 'loading';
  const words = showText && text ? readableResult(text) : '';
  const argsText = ask?.kind === 'call' ? readableArgs(ask.args) : '';
  return (
    <section ref={root} onMouseEnter={() => { pointerOver.current = true; }} onMouseLeave={() => { pointerOver.current = false; if (heldHeight.current !== null) { applyHeight(heldHeight.current); heldHeight.current = null; } }} aria-label={`App view from ${server}`} aria-busy={status === 'loading'} className="my-2 max-w-full rounded border border-ink-700 bg-ink-900 font-sans text-[13px] text-ink-200">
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
          title={`App view from ${server}: ${tool}`}
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          onLoad={() => {
            // A frame that loads again has navigated away. Its window is the same, so the host treats the view as gone.
            noteWindow();
            loads.current += 1;
            if (loads.current > 1) void teardown('gone', false);
          }}
          style={{ width: '100%', height, maxHeight: CARD_MAX_HEIGHT_PX, border: 0, display: 'block' }}
        />
      ) : null}
      {status === 'live' ? (
        <p className="px-2 pt-1 text-[12px] text-warn">Never type a password here. Codoptic cannot see inside this view.</p>
      ) : null}
      {netAsk.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-700 px-2 py-1" role="status">
          <span className="min-w-0 break-all">This card wants to load from {netAsk.join(', ')}</span>
          <span className="flex shrink-0 gap-2">
            <button type="button" onClick={() => void allowNetwork()} className="ui-target rounded px-2 hover:bg-ink-850">
              Allow
            </button>
            <button type="button" onClick={() => setNetAsk([])} className="ui-target rounded px-2 hover:bg-ink-850">
              Not now
            </button>
          </span>
        </div>
      ) : null}
      {modelLine ? (
        <div className="flex items-center justify-between gap-2 border-t border-ink-700 px-2 py-1" role="status">
          <span className="max-h-24 min-w-0 overflow-auto whitespace-pre-wrap break-words">The card adds: {modelLine}</span>
          <button type="button" onClick={() => { setModelLine(null); if (conversation !== undefined) dropCardLine(conversation, label); }} className="ui-target shrink-0 rounded px-2 hover:bg-ink-850">
            Leave it out
          </button>
        </div>
      ) : null}
      {ask ? (
        <div role="alertdialog" aria-labelledby={`ask-${id}`} className="border-t border-ink-700 px-2 py-2">
          <p id={`ask-${id}`}>
            {ask.kind === 'call' ? (
              <>
                <strong>{server}</strong> wants to run <code>{ask.name}</code>. It may change something.
              </>
            ) : (
              <>
                This view wants to open <strong className="break-all">{ask.url}</strong> in a new window.
              </>
            )}
          </p>
          {ask.kind === 'call' ? <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-ink-850 p-2 text-[12px]">{argsText}</pre> : null}
          <div className="mt-1 flex gap-2">
            <button type="button" onClick={() => decide(true)} aria-label={ask.kind === 'call' ? `Allow ${ask.name} on ${server}` : 'Allow opening the link'} className="ui-target rounded border border-ink-600 px-2 hover:bg-ink-850">
              Allow
            </button>
            <button type="button" onClick={() => decide(false)} aria-label={ask.kind === 'call' ? `Don't allow ${ask.name} on ${server}` : "Don't allow opening the link"} className="ui-target rounded border border-ink-600 px-2 hover:bg-ink-850">
              Don&apos;t allow
            </button>
          </div>
        </div>
      ) : null}
      {showText ? (
        <div className="px-2 py-1 text-ink-400">
          {status === 'parked' ? 'Closed to make room for newer app views. ' : status === 'stopped' ? 'Stopped. ' : status === 'closed' ? 'Closed. ' : status === 'gone' ? 'The view moved to another address and was closed. ' : ''}
          {words ? <span className="whitespace-pre-wrap break-words">{words.slice(0, 600)}</span> : null}
          {status === 'parked' || status === 'closed' || status === 'error' || status === 'gone' ? (
            <button type="button" onClick={openAgain} className="ui-target ml-2 rounded px-2 text-accent hover:underline">
              Open again
            </button>
          ) : null}
        </div>
      ) : null}
      {status === 'loading' ? <p role="status" className="px-2 py-1 text-ink-400">Loading the app view…</p> : null}
      {note || added ? (
        <p role="status" aria-live="polite" className="flex flex-wrap items-center gap-x-2 px-2 pb-1 text-ink-400">
          <span>{note}</span>
          {added ? (
            <button type="button" onClick={undoDraft} className="ui-target rounded px-2 text-accent hover:underline" aria-label={`Undo: take the text from ${server} out of the message box`}>
              Undo
            </button>
          ) : null}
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
