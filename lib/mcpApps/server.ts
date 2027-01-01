import { randomBytes } from 'node:crypto';
import type { CardToolResult, McpSession } from '@/lib/code-space/runtime/mcp/session';
import { processShared } from '@/lib/processShared';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import { planCardCall, type CallPlan, type Permission } from './policy';
import { planTurnCall } from './turnRule';
import { CARD_MIME, MAX_CARD_HTML_BYTES } from './constants';
import { loadCardHtml, loadCardNetwork, loadCardResult, sha256, storeCardHtml, storeCardNetwork, storeCardResult } from './store';
import { recordKeptCard, type KeptRef } from './owners';
import { declaredHosts, networkHostOf } from './network';
import { allowHostsFor, allowedHostsOf } from './networkStore';
import { evaluateRules, loadRules } from '@/lib/code-space/runtime/permissionRules';

/**
 * Server side of the app views: reads a card's view, runs a card's tool call, and keeps what a card needs once its tool has run.
 * The decision for each call is in policy.ts. A card never names a session: it names a key, made from the project folder, the
 * scope, the server's name and its configuration, so two projects with a server named "db" never share one.
 * The registry lives once per process (processShared), because Next can load this module twice.
 */
const ASK_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_ASKS = 200;
/** Of one app. Past this its calls are refused until one is used or runs out, so a card cannot push out the question a person is answering. */
const MAX_PENDING_ASKS_PER_APP = 10;

type Registered = { session: McpSession; name: string; root?: string };
type AskEntry = { key: string; tool: string; digest: string };
type PendingAsk = AskEntry & { expires: number };
/** The access level of each kept run, by its answer's id. A run whose id was kept with two levels forgets both (then its calls ask). */
const MAX_RUNS = 500;
/**
 * How a card brings its server back after the run ended: revive (null when running, else the reason in words), and retire. `hold`
 * keeps a server that closes by itself open while a card's call runs; what it returns is called when the call ends.
 * `stillOn` reads the person's list as it is now: null, or why the server may not be used any more. It is asked before every call, because
 * a running server outlives the moment it is turned off. `rulesRoot` is the
 * project that approved the server, for one that has no run: that project's deny and ask rules hold, and its allow rules lift nothing.
 */
export type CardServerHooks = { revive: () => Promise<string | null>; retire: () => Promise<void>; hold?: () => (failed: boolean) => void; stillOn?: () => Promise<string | null>; rulesRoot?: string };
/** The time a server a card started stays up after the card's last call. */
export const CARD_KEEP_MS = 60 * 1000;
type Registry = {
  servers: Map<string, Registered>;
  asks: Map<string, PendingAsk>;
  runs: Map<string, AutonomyLevel | null>;
  hooks: Map<string, CardServerHooks>;
  kept: Map<string, ReturnType<typeof setTimeout>>;
};

const registry = (): Registry =>
  processShared<Registry>('mcpApps.registry', () => ({ servers: new Map(), asks: new Map(), runs: new Map(), hooks: new Map(), kept: new Map() }));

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

/** `root` is the project the server belongs to: its permission rules apply to a card's call as they do to a turn's. */
export function registerCardServer(key: string, name: string, session: McpSession, hooks?: CardServerHooks, root?: string): void {
  registry().servers.set(key, { session, name, ...(root ? { root } : {}) });
  if (hooks) rememberHooks(key, hooks);
}

function rememberHooks(key: string, hooks: CardServerHooks): void {
  const all = registry().hooks;
  all.delete(key);
  all.set(key, hooks);
  while (all.size > MAX_RUNS) all.delete(all.keys().next().value as string);
}

/** The way back to a card's server. After a restart nothing is registered: one of the person's own servers is found again by its key. */
async function hooksFor(key: string): Promise<CardServerHooks | undefined> {
  const known = registry().hooks.get(key);
  if (known) return known;
  const found = await import('@/lib/tic/connectors/mcp').then((tic) => tic.cardHooksByKey(key)).catch(() => undefined);
  if (found) rememberHooks(key, found);
  return found;
}

const NOT_FOUND_AGAIN = 'Codoptic has no record of it here, so send the request again in this chat to start it';

/** Keeps a server a card started up for CARD_KEEP_MS from now; each card call starts the minute again. */
function keepFor(key: string): void {
  const kept = registry().kept;
  clearTimeout(kept.get(key));
  const timer = setTimeout(() => {
    kept.delete(key);
    void registry().hooks.get(key)?.retire().catch(() => undefined);
  }, CARD_KEEP_MS);
  timer.unref?.();
  kept.set(key, timer);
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
export async function keepCardRun(session: McpSession, key: string, uri: string, result: CardToolResult | undefined, autonomy?: AutonomyLevel, owner?: { sessionId: string; runId: string }): Promise<CardRef> {
  let htmlHash: string | undefined;
  try {
    const view = await session.readCardResource(uri);
    htmlHash = (await storeCardHtml(view.html)) ?? undefined;
    if (htmlHash) await storeCardNetwork(htmlHash, declaredHosts(view.csp)).catch(() => undefined);
  } catch {
    htmlHash = undefined;
  }
  const resultId = result ? ((await storeCardResult(result).catch(() => null)) ?? undefined) : undefined;
  if (resultId && autonomy) rememberRun(resultId, autonomy);
  if (owner) {
    // The files belong to the run they were kept for: they go when its conversation or its record goes (owners.ts). Never throws.
    const refs: KeptRef[] = [...(htmlHash ? [{ kind: 'html' as const, id: htmlHash }] : []), ...(resultId ? [{ kind: 'results' as const, id: resultId }] : [])];
    await recordKeptCard(owner.sessionId, owner.runId, refs).catch(() => undefined);
  }
  return { uri, key, ...(htmlHash ? { htmlHash } : {}), ...(resultId ? { resultId } : {}) };
}

export interface ViewRef {
  key?: string;
  uri: string;
  htmlHash?: string;
  resultId?: string;
}

/** The addresses a view declares, and the ones the person allowed for it (a declared one only). */
export interface ViewNetwork {
  declared: string[];
  allowed: string[];
}

export type ViewAnswer = { ok: true; html: string; mimeType: string; result?: CardToolResult; network: ViewNetwork } | { ok: false; code: string; reason: string };

async function networkOf(key: string | undefined, uri: string, declared: string[]): Promise<ViewNetwork> {
  const allowed = key ? (await allowedHostsOf(key, uri)).filter((host) => declared.includes(host)) : [];
  return { declared, allowed };
}

/** The card's view: the kept page when there is one, else the live server's. The kept answer of the run comes with it when it exists. */
export async function readView(ref: ViewRef): Promise<ViewAnswer> {
  const kept = ref.resultId ? ((await loadCardResult(ref.resultId)) as CardToolResult | null) : null;
  if (ref.htmlHash) {
    const html = await loadCardHtml(ref.htmlHash);
    if (html !== null) {
      const declared = await loadCardNetwork(ref.htmlHash);
      return { ok: true, html, mimeType: CARD_MIME, ...(kept ? { result: kept } : {}), network: await networkOf(ref.key, ref.uri, declared) };
    }
  }
  // After a restart the app is not running: the card starts it again through its normal approval and start, as a call does, or says why not.
  const key = ref.key;
  if (key && (!registry().servers.get(key) || registry().servers.get(key)!.session.state !== 'ready')) {
    const hooks = await hooksFor(key);
    const reason = hooks ? await hooks.revive().catch(() => 'the app did not start') : NOT_FOUND_AGAIN;
    if (reason !== null || registry().servers.get(key)?.session.state !== 'ready') return { ok: false, code: 'server_not_running', reason: `The app is not running: ${reason ?? 'it did not start'}.` };
  }
  const entry = key ? registry().servers.get(key) : undefined;
  if (!entry || entry.session.state !== 'ready') return { ok: false, code: 'server_not_running', reason: 'The app is not running, so its view cannot open.' };
  try {
    const view = await entry.session.readCardResource(ref.uri);
    if (view.html.length > MAX_CARD_HTML_BYTES) return { ok: false, code: 'mcp_card_too_large', reason: 'The app view is too large, so it is not shown.' };
    return { ok: true, html: view.html, mimeType: view.mimeType, ...(kept ? { result: kept } : {}), network: await networkOf(ref.key, ref.uri, declaredHosts(view.csp)) };
  } catch (error) {
    const code = typeof (error as { code?: unknown }).code === 'string' ? String((error as { code: string }).code) : 'view_failed';
    return { ok: false, code, reason: code === 'mcp_card_too_large' ? 'The app view is too large, so it is not shown.' : 'The app view could not be read.' };
  }
}

/**
 * The person allowed some of a card's declared addresses. Only those it declares are kept (a card cannot approve its own list),
 * and the answer is the card's allowed list after the change. Nothing else about the view changes.
 */
export async function allowCardNetwork(ref: ViewRef, hosts: readonly string[]): Promise<{ ok: true; allowed: string[] } | { ok: false; reason: string }> {
  const view = await readView(ref);
  if (!view.ok) return { ok: false, reason: view.reason };
  const wanted = hosts.map((host) => networkHostOf(`https://${host}`)).filter((host): host is string => host !== null && view.network.declared.includes(host));
  if (wanted.length === 0 || !ref.key) return { ok: false, reason: 'None of those addresses is one this app declares.' };
  const kept = await allowHostsFor(ref.key, ref.uri, wanted);
  return { ok: true, allowed: kept.filter((host) => view.network.declared.includes(host)) };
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
function issueAsk(entry: AskEntry): string | null {
  const asks = registry().asks;
  const now = Date.now();
  for (const [id, ask] of asks) if (ask.expires <= now) asks.delete(id);
  // Never the oldest one dropped for a new one: that may be the question on the screen.
  if (asks.size >= MAX_PENDING_ASKS || [...asks.values()].filter((ask) => ask.key === entry.key).length >= MAX_PENDING_ASKS_PER_APP) return null;
  const id = randomBytes(16).toString('hex');
  asks.set(id, { ...entry, expires: now + ASK_TTL_MS });
  return id;
}

/** Questions the person refused, or that went away with their card: they no longer count, so the app can ask again when it is let. Nothing runs. */
export function dropAsks(key: string, ids: readonly string[]): void {
  const asks = registry().asks;
  for (const id of ids) if (asks.get(id)?.key === key) asks.delete(id);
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
  let entry = registry().servers.get(input.key);
  if (!entry || entry.session.state !== 'ready') {
    // The run is over, or the server stopped: the server starts again through its normal approval and start, or says why not.
    const hooks = await hooksFor(input.key);
    const reason = hooks ? await hooks.revive().catch(() => 'the app did not start') : NOT_FOUND_AGAIN;
    entry = registry().servers.get(input.key);
    if (reason !== null || !entry || entry.session.state !== 'ready') {
      return { ok: false, code: 'server_not_running', reason: `The app is not running: ${reason ?? 'it did not start'}.` };
    }
  }
  const off = await registry().hooks.get(input.key)?.stillOn?.();
  if (off) return { ok: false, code: 'server_not_running', reason: `The app can't be used: ${off}.` };
  if (registry().hooks.has(input.key)) keepFor(input.key);
  const session = entry.session;
  const info = session.toolInfo(input.tool);
  const permission = await choiceFor(entry.name, input.tool);
  const appVisible = info?.appVisible === true;
  const toolName = `mcp__${entry.name}__${input.tool}`;
  let decision: CallPlan = permission === null
    ? planTurnCall({ name: toolName, appVisible, autonomy: autonomyOf(input.runId) })
    : planCardCall({ sameServer: true, appVisible, permission, readOnly: info?.readOnly === true });
  // The project's own rules come first, as in a turn: deny refuses; ask asks; allow lifts an ask (not one the person set to ask every time).
  const hooks = registry().hooks.get(input.key);
  const rulesRoot = entry.root ?? hooks?.rulesRoot;
  const verdict = rulesRoot ? evaluateRules(await loadRules(rulesRoot), toolName, input.args, rulesRoot) : null;
  if (verdict?.effect === 'deny') decision = { plan: 'refuse', why: `your permission rule "${verdict.rule}" denies it` };
  else if (verdict?.effect === 'ask' && decision.plan === 'run') decision = { plan: 'ask', why: `your permission rule "${verdict.rule}" asks before this runs` };
  else if (entry.root && verdict?.effect === 'allow' && decision.plan === 'ask' && permission !== 'ask') decision = { plan: 'run' };
  if (decision.plan === 'refuse') return { ok: false, code: 'refused', reason: decision.why };
  if (decision.plan === 'ask') {
    const call: AskEntry = { key: input.key, tool: input.tool, digest: digestOf(input.args) };
    if (!spendAsk(input.askId, call)) {
      const askId = issueAsk(call);
      if (!askId) return { ok: false, code: 'refused', reason: 'the app has asked too many questions; it can ask again in a few minutes' };
      return { ok: false, code: 'needs_confirmation', reason: decision.why, askId };
    }
  }
  const release = hooks?.hold?.();
  let failed = false;
  try {
    const outcome = await session.callTool(input.tool, input.args, { signal: input.signal });
    return { ok: true, text: outcome.text, isError: outcome.isError, ...(outcome.card ? { card: outcome.card } : {}), ...(outcome.result ? { result: outcome.result } : {}) };
  } catch (error) {
    failed = true;
    return { ok: false, code: 'call_failed', reason: error instanceof Error ? error.message.slice(0, 300) : 'The call failed.' };
  } finally {
    release?.(failed);
  }
}

/** For tests: forget every server and every ask. */
export function resetCardRegistryForTests(): void {
  for (const timer of registry().kept.values()) clearTimeout(timer);
  registry().kept.clear();
  registry().servers.clear();
  registry().asks.clear();
  registry().runs.clear();
  registry().hooks.clear();
}
