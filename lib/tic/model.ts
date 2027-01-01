/**
 * Which model reads a step. A conversation holding the person's private data goes only to a model on this Mac
 * (decided 28 Dec 2026); there is no falling back to a cloud model when the local one is not running.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { chatTurnWithToolsStream, type ProviderSession } from '@/lib/agent/providers';
import { resolveProviderApiKey } from '@/lib/agent/providers/credentials';
import { getProviderDefaultModel, getProviderFastModel } from '@/lib/agent/utils/provider-models';
import { detectServers } from '@/lib/local-models/probe';
import type { AssistantTurn, ChatMessage, ToolSpec } from '@/lib/agent/providers/types';
import { defaultIsRetryable, providerFailureKind } from '@/lib/agent/providers/retry';
import type { TicModel } from './loop';
import { TIC_USAGE_PROJECT } from './types';

/** Where this Mac's own model is served, if the person named one. */
export interface LocalChoice { endpoint?: string; model?: string }

export class NoLocalModel extends Error {
  override readonly name = 'NoLocalModel';
  constructor() {
    super('This needs the model on this Mac, because it involves your private data, and that model isn’t running. Start it, then ask again.');
  }
}

const LOOPBACK = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;

/**
 * Local models are slow on a Mac: the first words of a long prompt can take minutes, then words come steadily. A model on this Mac
 * that sends nothing for the first limit, or for the gap after its first words, is hung and is given up. A reply that is gathered
 * whole (the providers say so with a status first, as a tool-call shim does) is given the old ten minutes, as it arrives all at once.
 */
export const LOCAL_FIRST_WORD_MS = 8 * 60_000;
export const LOCAL_GAP_MS = 5 * 60_000;
export const LOCAL_GATHERED_MS = 10 * 60_000;
/** With no words this long, the person is told the reply is still being worked on. */
export const SLOW_NOTE_MS = 60_000;
export const SLOW_WORDS = 'Still working on it on this Mac. It is slow here, so this can take a few minutes.';

/** A model on this Mac that stopped sending words. It is not asked again by itself: the person asks again. */
export class StalledModel extends Error {
  override readonly name = 'StalledModel';
  constructor() {
    super('The model on this Mac stopped answering, so Tic gave up on this reply. Ask again in a moment.');
  }
}

/** The local model to use: the one named in settings, else the first server found on this Mac. Never a remote address. */
export async function localSession(choice: LocalChoice = {}): Promise<ProviderSession | null> {
  if (choice.endpoint && !LOOPBACK.test(choice.endpoint)) return null;
  const servers = await detectServers(choice.endpoint ? [choice.endpoint] : ['http://127.0.0.1:8097/v1']).catch(() => []);
  const server = choice.endpoint ? servers.find((item) => item.baseUrl.replace(/\/+$/, '') === choice.endpoint!.replace(/\/+$/, '')) : servers.find((item) => LOOPBACK.test(item.baseUrl));
  const model = choice.model || server?.models[0]?.id;
  if (!server || !model || !LOOPBACK.test(server.baseUrl)) return null;
  return { id: 'local', model, endpoint: server.baseUrl, apiKey: '', thinking: false };
}

/** Set while a background turn (brief, check-in, routine) runs, so its model calls can take the cheaper route. */
const backgroundTurn = new AsyncLocalStorage<boolean>();

/** Runs `work` as a background turn. Only the model choice changes; private turns still stay on this Mac. */
export function inBackground<T>(work: () => Promise<T>): Promise<T> {
  return backgroundTurn.run(true, work);
}

/** The cloud model: the default, or Codoptic's fast route for background turns (the one it already uses for background roles). */
export function cloudSession(background = false): ProviderSession {
  const model = background ? getProviderFastModel('freerouter', getProviderDefaultModel('freerouter')) : getProviderDefaultModel('freerouter');
  return { id: 'freerouter', model, apiKey: resolveProviderApiKey('freerouter') };
}

export interface ModelChoice {
  local: () => Promise<ProviderSession | null>;
  cloud: (background: boolean) => ProviderSession;
  /** Words as they are written, for the screen. */
  onDelta?: (delta: string) => void;
  /** Called before a failed reply is asked again, so the words of the failed attempt come off the screen. */
  onRetry?: () => void;
  /** Told when a reply on this Mac has gone quiet for a while (true), and when words start again (false). */
  onSlow?: (slow: boolean) => void;
}

/** Tries a reply again this many times at most after a transient failure, waiting a little longer each time. */
export const MAX_REPLY_RETRIES = 2;
const RETRY_WAIT_MS = 1_500;

export function ticModel({ local, cloud, onDelta, onRetry, onSlow }: ModelChoice): TicModel {
  return async (messages, tools, facts, signal): Promise<AssistantTurn> => {
    let session = facts.private ? await local() : cloud(backgroundTurn.getStore() === true);
    // Checked here too, not only where the session is found: private words never leave this Mac.
    if (!session || (facts.private && !LOOPBACK.test(session.endpoint ?? ''))) throw new NoLocalModel();
    for (let attempt = 0; ; attempt++) {
      try {
        const onThisMac = LOOPBACK.test(session.endpoint ?? '');
        return await streamReply(session, messages, tools, signal, onDelta, onThisMac ? { onSlow: onSlow ?? (() => undefined) } : undefined);
      } catch (err) {
        // A hung model on this Mac is not asked again: the person asks again when they are ready.
        if (err instanceof StalledModel) throw err;
        // The fast model cannot be had just now: the main one does the background work. A private turn never comes here.
        const main = facts.private || signal?.aborted || providerFailureKind(err) !== 'model_missing' ? null : cloud(false);
        if (main && main.model !== session.model) {
          session = main;
          onRetry?.();
          continue;
        }
        // A reply that broke off after its first words is asked again; the words it had written are taken off the screen.
        if (signal?.aborted || attempt >= MAX_REPLY_RETRIES || !defaultIsRetryable(err)) throw err;
        onRetry?.();
        await new Promise((resolve) => setTimeout(resolve, RETRY_WAIT_MS * (attempt + 1)));
        if (signal?.aborted) throw err;
      }
    }
  };
}

/** Watches a reply from a model on this Mac: a note when it is slow, and a give-up when it stops for good. */
interface Watch { onSlow: (slow: boolean) => void }

async function streamReply(session: ProviderSession, messages: ChatMessage[], tools: ToolSpec[], signal: AbortSignal | undefined, onDelta: ((delta: string) => void) | undefined, watch?: Watch): Promise<AssistantTurn> {
  let turn: AssistantTurn | null = null;
  // The stream is stopped by the person's own signal, or by the watch when the model goes silent.
  const stop = new AbortController();
  const stopNow = () => stop.abort();
  signal?.addEventListener('abort', stopNow, { once: true });
  let stalled = false;
  let slowShown = false;
  let gathered = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number) => {
    clearTimeout(idle);
    idle = setTimeout(() => { stalled = true; stop.abort(); }, ms);
  };
  const slow = watch ? setTimeout(() => { slowShown = true; watch.onSlow(true); }, SLOW_NOTE_MS) : undefined;
  if (watch) arm(LOCAL_FIRST_WORD_MS);
  try {
    for await (const event of chatTurnWithToolsStream(session, messages, tools, { signal: stop.signal, usage: { kind: 'chat', agent: 'codoptic', project: TIC_USAGE_PROJECT } })) {
      if (watch) {
        // A status before any words says the reply is gathered whole: it gets the longer limit until it arrives.
        if (event.type === 'status') gathered = true;
        if (event.type !== 'status') {
          clearTimeout(slow);
          if (slowShown) { slowShown = false; watch.onSlow(false); }
        }
        arm(gathered ? LOCAL_GATHERED_MS : LOCAL_GAP_MS);
      }
      if (event.type === 'text_delta') onDelta?.(event.delta);
      if (event.type === 'final') turn = event.turn;
    }
  } catch (error) {
    if (stalled) throw new StalledModel();
    throw error;
  } finally {
    clearTimeout(idle);
    clearTimeout(slow);
    signal?.removeEventListener('abort', stopNow);
    if (slowShown) watch?.onSlow(false);
  }
  if (!turn) throw new Error('The model sent no reply.');
  return turn;
}
