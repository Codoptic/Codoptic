import { randomBytes } from 'node:crypto';
import type { CardToolResult, McpSession } from '@/lib/code-space/runtime/mcp/session';
import { processShared } from '@/lib/processShared';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import { planCardCall, type CallPlan, type Permission } from './policy';
import { planTurnCall } from './turnRule';
import { CARD_MIME, MAX_CARD_HTML_BYTES } from './constants';
import { loadCardHtml, loadCardResult, sha256, storeCardHtml, storeCardResult } from './store';

/**
 * Server side of the app views: reads a card's view, runs a card's tool call, and keeps what a card needs once its tool has run.
 * The decision for each call is in policy.ts. A card never names a session: it names a key, made from the project folder, the
 * scope, the server's name and its configuration, so two projects with a server named "db" never share one.
 * The registry lives once per process (processShared), because Next can load this module twice.
 */
const ASK_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_ASKS = 200;

type Registered = { session: McpSession; name: string };
type AskEntry = { key: string; tool: string; digest: string };
type PendingAsk = AskEntry & { expires: number };
/** The access level of each kept run, by its answer's id. A run whose id was kept with two levels forgets both (then its calls ask). */
const MAX_RUNS = 500;
type Registry = { servers: Map<string, Registered>; asks: Map<string, PendingAsk>; runs: Map<string, AutonomyLevel | null> };

const registry = (): Registry => processShared<Registry>('mcpApps.registry', () => ({ servers: new Map(), asks: new Map(), runs: new Map() }));

function rememberRun(runId: string, autonomy: AutonomyLevel): void {
  const runs = registry().runs;
  const known = runs.get(runId);
  runs.delete(runId);
  runs.set(runId, known === undefined || known === autonomy ? autonomy : null);
  while (runs.size > MAX_RUNS) runs.delete(runs.keys().next().value as string);
}

function autonomyOf(runId: string | undefined): AutonomyLevel | undefined {
  if (!runId) return undefined;
  return registry().runs.get(runId) ?? undefined;
}

/** The key of one server of one project: folder, scope, name and configuration. */
export function cardServerKey(input: { root: string; scope: string; name: string; fingerprint: string }): string {
  return sha256(JSON.stringify([input.root, input.scope, input.name, input.fingerprint])).slice(0, 32);
}

export function registerCardServer(key: string, name: string, session: McpSession): void {
  registry().servers.set(key, { session, name });
}

export function unregisterCardServer(key: string, session?: McpSession): void {
  const servers = registry().servers;
  if (!session || servers.get(key)?.session === session) servers.delete(key);
}

/** A card's pointer, as a tool result gives it: the view's address, the server's key, and what was kept for this run. */
export interface CardRef {
  uri: string;
  key: string;
  htmlHash?: string;
  resultId?: string;
}

/**
 * Keeps what a card needs when its tool has run: its page (once for each content hash) and the answer (cut when it is over the
 * limit). The run's access level is kept with the answer, so the card's later calls ask exactly as that run would. Never throws.
 */
export async function keepCardRun(session: Pick<McpSession, 'readCardResource'>, key: string, uri: string, result: CardToolResult | undefined, autonomy?: AutonomyLevel): Promise<CardRef> {
  let htmlHash: string | undefined;
  try {
    const view = await session.readCardResource(uri);
    htmlHash = (await storeCardHtml(view.html)) ?? undefined;
  } catch {
    htmlHash = undefined;
  }
  const resultId = result ? ((await storeCardResult(result).catch(() => null)) ?? undefined) : undefined;
  if (resultId && autonomy) rememberRun(resultId, autonomy);
  return { uri, key, ...(htmlHash ? { htmlHash } : {}), ...(resultId ? { resultId } : {}) };
}

export interface ViewRef {
  key?: string;
  uri: string;
  htmlHash?: string;
  resultId?: string;
}

export type ViewAnswer = { ok: true; html: string; mimeType: string; result?: CardToolResult } | { ok: false; code: string; reason: string };

/** The card's view: the kept page when there is one, else the live server's. The kept answer of the run comes with it when it exists. */
export async function readView(ref: ViewRef): Promise<ViewAnswer> {
  const kept = ref.resultId ? ((await loadCardResult(ref.resultId)) as CardToolResult | null) : null;
  if (ref.htmlHash) {
    const html = await loadCardHtml(ref.htmlHash);
    if (html !== null) return { ok: true, html, mimeType: CARD_MIME, ...(kept ? { result: kept } : {}) };
  }
  const entry = ref.key ? registry().servers.get(ref.key) : undefined;
  if (!entry || entry.session.state !== 'ready') return { ok: false, code: 'server_not_running', reason: 'The app is not running, so its view cannot open.' };
  try {
    const view = await entry.session.readCardResource(ref.uri);
    if (view.html.length > MAX_CARD_HTML_BYTES) return { ok: false, code: 'mcp_card_too_large', reason: 'The app view is too large, so it is not shown.' };
    return { ok: true, html: view.html, mimeType: view.mimeType, ...(kept ? { result: kept } : {}) };
  } catch (error) {
    const code = typeof (error as { code?: unknown }).code === 'string' ? String((error as { code: string }).code) : 'view_failed';
    return { ok: false, code, reason: code === 'mcp_card_too_large' ? 'The app view is too large, so it is not shown.' : 'The app view could not be read.' };
  }
}

export type CallAnswer =
  | { ok: true; text: string; isError: boolean; card?: string; result?: CardToolResult }
  | { ok: false; code: 'needs_confirmation' | 'refused' | 'server_not_running' | 'call_failed'; reason: string; askId?: string };

/** For tests: replaces the person's choice for a tool. Null goes back to the Plugins page's choice. */
let choiceOverride: ((name: string, tool: string) => Promise<Permission | null>) | null = null;
export function setCardChoiceForTests(override: ((name: string, tool: string) => Promise<Permission | null>) | null): void {
  choiceOverride = override;
}

/** The person's choice for a tool of an app on the Plugins page. Null when the server is not such an app: the turn's rule decides then. */
async function choiceFor(name: string, tool: string): Promise<Permission | null> {
  if (choiceOverride) return choiceOverride(name, tool);
  try {
    const answer = await (await import('@/lib/plugins/permissions')).permissionFor(name, tool);
    return answer.known ? answer.permission : null;
  } catch {
    return null;
  }
}

/** The arguments in one stable text, so the same call has the same digest whatever the order of its keys. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((name) => `${JSON.stringify(name)}:${stable(object[name])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function digestOf(args: Record<string, unknown>): string {
  return sha256(stable(args));
}

/** The server gives out an ask for one call: it names the key, the tool and the arguments, lasts a few minutes, and is used once. */
function issueAsk(entry: AskEntry): string {
  const asks = registry().asks;
  const now = Date.now();
  for (const [id, ask] of asks) if (ask.expires <= now) asks.delete(id);
  while (asks.size >= MAX_PENDING_ASKS) asks.delete(asks.keys().next().value as string);
  const id = randomBytes(16).toString('hex');
  asks.set(id, { ...entry, expires: now + ASK_TTL_MS });
  return id;
}

/** Uses an ask. It is removed whatever the answer, so an ask is never used twice. True only when it was given out for this very call. */
function spendAsk(id: string | undefined, entry: AskEntry): boolean {
  if (!id) return false;
  const asks = registry().asks;
  const ask = asks.get(id);
  asks.delete(id);
  return Boolean(ask && ask.key === entry.key && ask.tool === entry.tool && ask.digest === entry.digest && ask.expires > Date.now());
}

/**
 * Runs one card call. A call that needs asking runs only with an ask the server gave out for this same call. A flag from the
 * card alone is not an approval: it gets a new ask back instead, and nothing runs.
 */
export async function runCardCall(input: { key: string; tool: string; args: Record<string, unknown>; askId?: string; runId?: string; signal?: AbortSignal }): Promise<CallAnswer> {
  const entry = registry().servers.get(input.key);
  if (!entry || entry.session.state !== 'ready') return { ok: false, code: 'server_not_running', reason: 'The app is not running.' };
  const session = entry.session;
  const info = session.toolInfo(input.tool);
  const permission = await choiceFor(entry.name, input.tool);
  const appVisible = info?.appVisible === true;
  const decision: CallPlan = permission === null
    ? planTurnCall({ name: `mcp__${entry.name}__${input.tool}`, appVisible, autonomy: autonomyOf(input.runId) })
    : planCardCall({ sameServer: true, appVisible, permission, readOnly: info?.readOnly === true });
  if (decision.plan === 'refuse') return { ok: false, code: 'refused', reason: decision.why };
  if (decision.plan === 'ask') {
    const call: AskEntry = { key: input.key, tool: input.tool, digest: digestOf(input.args) };
    if (!spendAsk(input.askId, call)) return { ok: false, code: 'needs_confirmation', reason: decision.why, askId: issueAsk(call) };
  }
  try {
    const outcome = await session.callTool(input.tool, input.args, { signal: input.signal });
    return { ok: true, text: outcome.text, isError: outcome.isError, ...(outcome.card ? { card: outcome.card } : {}), ...(outcome.result ? { result: outcome.result } : {}) };
  } catch (error) {
    return { ok: false, code: 'call_failed', reason: error instanceof Error ? error.message.slice(0, 300) : 'The call failed.' };
  }
}

/** For tests: forget every server and every ask. */
export function resetCardRegistryForTests(): void {
  registry().servers.clear();
  registry().asks.clear();
  registry().runs.clear();
}
