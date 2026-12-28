/**
 * Which model reads a step. A conversation holding the person's private data goes only to a model on this Mac
 * (decided 28 Dec 2026); there is no falling back to a cloud model when the local one is not running.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { chatTurnWithToolsStream, type ProviderSession } from '@/lib/agent/providers';
import { resolveProviderApiKey } from '@/lib/agent/providers/credentials';
import { getProviderDefaultModel, getProviderFastModel } from '@/lib/agent/utils/provider-models';
import { detectServers } from '@/lib/local-models/probe';
import type { AssistantTurn } from '@/lib/agent/providers/types';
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
}

export function ticModel({ local, cloud, onDelta }: ModelChoice): TicModel {
  return async (messages, tools, facts, signal): Promise<AssistantTurn> => {
    const session = facts.private ? await local() : cloud(backgroundTurn.getStore() === true);
    // Checked here too, not only where the session is found: private words never leave this Mac.
    if (!session || (facts.private && !LOOPBACK.test(session.endpoint ?? ''))) throw new NoLocalModel();
    let turn: AssistantTurn | null = null;
    for await (const event of chatTurnWithToolsStream(session, messages, tools, { signal, usage: { kind: 'chat', agent: 'codoptic', project: TIC_USAGE_PROJECT } })) {
      if (event.type === 'text_delta') onDelta?.(event.delta);
      if (event.type === 'final') turn = event.turn;
    }
    if (!turn) throw new Error('The model sent no reply.');
    return turn;
  };
}
