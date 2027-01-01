import { catalogueApp, CATALOGUE } from './catalogue';
import { fillAsks } from './fill';
import { notePluginsChanged } from './changes';
import { type PluginContext, clockOf, defaultContext, storeOf } from './context';
import { listApp, reasonOf, type ListResult } from './probe';
import { beginSignIn, cancelSignIn, hasPendingSignIn, type SignInOutcome } from './signIn';
import { catalogueOf, listedApp, listedApps, type ListedApp } from './listing';
import { agentsOf, DEFAULT_AGENTS, defaultsOf, kindOf, readPermissions, resolvePermission, updatePermissions, type PermissionsFile } from './permissions';
import { readState, updateState, MAX_CACHED_TOOLS, type CachedApp, type CachedTool, type StateFile } from './state';
import { type AppState, type AppTool, type CatalogueApp, type ConnectedApp, type PluginAction, type PluginAnswer, type PluginsView, type Permission } from './types';
import { addUserServer, removeUserServer, setUserServerDisabled, setUserServerClientId, type NewServer } from '../code-space/runtime/mcp/userServers';
import { forgetSecret } from '../code-space/runtime/mcp/secretRefs';
import { moveFolderSignInsAway, personSignInKey, signInKeyOf } from '../code-space/runtime/mcp/signInKey';
import { signOutOfServer } from '../code-space/runtime/mcp/oauthSignOut';
import { createPinnedFetch } from '../code-space/runtime/mcp/ssrf';
import { legacyPinOf, pinOf } from '../code-space/runtime/mcp/manager';
import { remoteUrlProblem, commandProblem, type McpServerSpec } from '../code-space/runtime/mcp/configFile';
import { parseMcpServerName } from '../code-space/runtime/mcpApproval';
import { mcpServerFingerprint } from '../code-space/runtime/mcpApproval';
import { EVERY_PROJECT, getMcpToolPins, grantMcpServerApproval, revokeMcpServerApproval, setMcpToolPins } from '../code-space/runtime/workspaceTrust';

/**
 * The Plugins page's service: the one list of outside apps that both agents use. The view reads files only; each action starts and
 * stops what it must, one action per app at a time (a double press waits for the first). Nothing here reads a key or prints one.
 */

/** The last line of an action that failed, in the person's words. */
const FAILED = 'Something went wrong. Try again.';

/** A tool is new, or changed, when the pins the person accepted do not match its pin now. */
export function changedIn(pins: Record<string, string> | undefined, tool: CachedTool): boolean {
  if (pins === undefined) return true;
  const stored = pins[tool.name];
  return stored === undefined || (stored !== tool.pin && stored !== tool.legacyPin);
}

const changedLine = (count: number): string =>
  count === 1 ? '1 tool is new or changed. Review it before it can run.' : `${count} tools are new or changed. Review them before they can run.`;

const where = (spec: McpServerSpec): string => (spec.transport === 'http' ? spec.url : [spec.command, ...spec.args].join(' '));

async function connectedOf(app: ListedApp, cached: CachedApp | undefined, perms: PermissionsFile, pins: Record<string, string> | undefined): Promise<ConnectedApp> {
  const off = app.spec.disabled === true;
  const money = app.catalogue?.money === true;
  const defaults = defaultsOf(perms, app.id);
  const tools: AppTool[] = (cached?.tools ?? []).map((tool) => {
    const resolved = resolvePermission({ kind: tool.kind, money, defaults, chosen: perms.apps[app.id]?.tools?.[tool.name], changed: changedIn(pins, tool), off });
    return { name: tool.name, description: tool.description, kind: tool.kind, permission: resolved.permission, alwaysAsks: resolved.alwaysAsks };
  });
  let state: AppState = cached?.state ?? 'failed';
  let says: string | undefined = cached?.says;
  if (!cached) says = 'Not checked yet. Press Check.';
  if (state === 'connecting' && !hasPendingSignIn(app.id)) {
    // A sign-in that was open when the app restarted is not waiting any more.
    state = 'failed';
    says = 'The sign-in did not finish. Press Reconnect to try again.';
  }
  if (off) {
    state = 'off';
    says = says ?? 'Turned off. No agent can use it.';
  } else if (state === 'on') {
    const changed = (cached?.tools ?? []).filter((tool) => changedIn(pins, tool)).length;
    if (changed > 0) says = changedLine(changed);
  }
  return {
    id: app.id,
    name: app.catalogue?.name ?? app.id,
    catalogue: app.catalogue,
    where: where(app.spec),
    state,
    ...(says ? { says } : {}),
    tools,
    defaults,
    ...(cached?.checkedAt !== undefined ? { checkedAt: cached.checkedAt } : {}),
    agents: agentsOf(perms, app.id),
  };
}

/** The Plugins page's view: the last known state, read from files. It starts nothing and waits for nothing on the network. */
export async function pluginsViewWith(ctx: PluginContext): Promise<PluginsView> {
  const [listed, cache, perms] = await Promise.all([listedApps(ctx.paths.userFile), readState(ctx.paths.stateFile), readPermissions(ctx.paths.permissionsFile)]);
  const connected: ConnectedApp[] = [];
  for (const app of listed) {
    const pins = await getMcpToolPins(EVERY_PROJECT, app.id, 'user', mcpServerFingerprint(app.spec));
    connected.push(await connectedOf(app, cache.apps[app.id], perms, pins));
  }
  return { connected, catalogue: [...CATALOGUE] };
}

export const pluginsView = (over: Partial<PluginContext> = {}): Promise<PluginsView> => pluginsViewWith(defaultContext(over));

/** Writes one app's last known state (and keeps its tools), with the time of the check. */
async function setState(ctx: PluginContext, id: string, state: AppState, says?: string): Promise<void> {
  await updateState((store: StateFile) => {
    const prior = store.apps[id];
    const next: CachedApp = { tools: prior?.tools ?? [], rejected: prior?.rejected ?? 0, state, checkedAt: clockOf(ctx) };
    if (says) next.says = says;
    store.apps[id] = next;
  }, ctx.paths.stateFile);
}

/**
 * Records a listing: the tools with their kinds and pins; the first listing after Connect is what the person approved, so it is pinned.
 * A later difference is not accepted here: it asks until the person sees it on the page (permission).
 */
async function recordListing(ctx: PluginContext, spec: McpServerSpec, result: ListResult, options: { hadSignIn: boolean; signInSaysText?: string }): Promise<void> {
  const id = spec.name;
  const fingerprint = mcpServerFingerprint(spec);
  if (result.ok) {
    const app = catalogueOf(spec);
    const catalogued = app !== null;
    const noAccount = app?.signIn === 'none' && app.url !== undefined;
    const kept = result.tools.slice(0, MAX_CACHED_TOOLS).map((tool) => ({
      name: tool.name,
      description: String(tool.description ?? '').slice(0, 400),
      kind: kindOf(tool, catalogued, noAccount),
      pin: pinOf(tool),
      legacyPin: legacyPinOf(tool),
    }));
    if ((await getMcpToolPins(EVERY_PROJECT, id, 'user', fingerprint)) === undefined) {
      await setMcpToolPins(EVERY_PROJECT, id, Object.fromEntries(kept.map((tool) => [tool.name, tool.pin])), { scope: 'user', fingerprint });
    }
    const pins = await getMcpToolPins(EVERY_PROJECT, id, 'user', fingerprint);
    const changed = kept.filter((tool) => changedIn(pins, tool)).length;
    const rejected = result.rejected + Math.max(0, result.tools.length - kept.length);
    await updateState((store) => {
      store.apps[id] = { state: 'on', tools: kept, rejected, checkedAt: clockOf(ctx), ...(changed > 0 ? { says: changedLine(changed) } : {}) };
    }, ctx.paths.stateFile);
    return;
  }
  const prior = (await readState(ctx.paths.stateFile)).apps[id];
  const kept = { tools: prior?.tools ?? [], rejected: prior?.rejected ?? 0, checkedAt: clockOf(ctx) };
  if (result.signIn) {
    const signedIn = options.hadSignIn;
    const says = options.signInSaysText ?? (signedIn ? 'Your sign-in has ended. Press Reconnect.' : 'Not signed in yet. Press Reconnect.');
    await updateState((state) => {
      state.apps[id] = { ...kept, state: signedIn ? 'expired' : 'failed', says };
    }, ctx.paths.stateFile);
    return;
  }
  await updateState((state) => {
    state.apps[id] = { ...kept, state: 'failed', says: `It did not answer: ${result.reason}.` };
  }, ctx.paths.stateFile);
}

/**
 * Lists the app once. Whether a sign-in was stored is read before the listing: a server that refuses a dead sign-in also clears it,
 * so the answer after the listing cannot tell an expired sign-in from one that was never made.
 */
async function listOnce(ctx: PluginContext, spec: McpServerSpec): Promise<{ result: ListResult; hadSignIn: boolean }> {
  const store = storeOf(ctx);
  const hadSignIn = spec.transport === 'http' && Boolean((await store.read(await signInKeyOf(store, spec))).tokens);
  const result = await listApp(spec, { store, ...(ctx.fetch ? { fetch: ctx.fetch } : {}) });
  return { result, hadSignIn };
}

/** Lists the app now and records what it said. */
async function checkNow(ctx: PluginContext, spec: McpServerSpec): Promise<void> {
  const { result, hadSignIn } = await listOnce(ctx, spec);
  const keyRefused = spec.transport === 'http' && catalogueApp(spec.name)?.signIn === 'key' ? 'The key was refused. Press Reconnect after you enter a new one.' : undefined;
  await recordListing(ctx, spec, result, { hadSignIn, ...(keyRefused ? { signInSaysText: keyRefused } : {}) });
}

async function approve(spec: McpServerSpec): Promise<void> {
  await grantMcpServerApproval(EVERY_PROJECT, spec.name, mcpServerFingerprint(spec));
}

async function answer(ctx: PluginContext, open?: string): Promise<PluginAnswer> {
  return { ok: true, view: await pluginsViewWith(ctx), ...(open ? { open } : {}) };
}

const fail = (says: string): PluginAnswer => ({ ok: false, says });

/** Starts a browser sign-in and records it; settles the state when the callback comes back. */
async function startSignIn(ctx: PluginContext, spec: McpServerSpec): Promise<PluginAnswer> {
  if (spec.transport !== 'http') return fail('That app has no browser sign-in.');
  await setState(ctx, spec.name, 'connecting');
  const begun = await beginSignIn({
    spec,
    store: storeOf(ctx),
    ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
    ...(ctx.signInTtlMs !== undefined ? { ttlMs: ctx.signInTtlMs } : {}),
    settle: (outcome: SignInOutcome) => settleSignIn(ctx, spec.name, outcome),
  });
  if (!begun.ok) {
    await setState(ctx, spec.name, 'failed', begun.says);
    return fail(begun.says);
  }
  if ('signedIn' in begun) {
    await checkNow(ctx, spec);
    return answer(ctx);
  }
  return answer(ctx, begun.open);
}

async function settleSignIn(ctx: PluginContext, id: string, outcome: SignInOutcome): Promise<void> {
  if (!outcome.ok) {
    await setState(ctx, id, 'failed', outcome.says);
    return;
  }
  const listed = await listedApp(id, ctx.paths.userFile);
  if (!listed) return;
  await moveFolderSignInsAway(storeOf(ctx), id, listed.spec.transport === 'http' ? listed.spec.url : undefined);
  await checkNow(ctx, listed.spec);
}

/** Connects a saved app: a browser sign-in when the app needs one, otherwise a listing. */
async function connectSaved(ctx: PluginContext, spec: McpServerSpec, signIn: boolean): Promise<PluginAnswer> {
  if (signIn && spec.transport === 'http') return startSignIn(ctx, spec);
  const { result, hadSignIn } = await listOnce(ctx, spec);
  if (!result.ok && result.signIn && spec.transport === 'http') return startSignIn(ctx, spec);
  await recordListing(ctx, spec, result, { hadSignIn });
  return answer(ctx);
}

/** Saves an entry under its name, or keeps the one already there. The name is the app's, so an entry of another kind is refused. */
async function saveEntry(ctx: PluginContext, shape: NewServer): Promise<McpServerSpec> {
  const existing = await listedApp(shape.name, ctx.paths.userFile);
  if (!existing) await addUserServer(ctx.paths.userFile, shape, storeOf(ctx));
  const saved = await listedApp(shape.name, ctx.paths.userFile);
  if (!saved) throw new Error('the app was not saved');
  return saved.spec;
}

async function connectApp(ctx: PluginContext, action: Extract<PluginAction, { do: 'connect' }>): Promise<PluginAnswer> {
  const listed = catalogueApp(action.id);
  if (!listed) return fail('That app is not in the catalogue.');
  // An app with asks is filled from what the person typed, and checked in words before anything is saved or started.
  const filled = listed.asks?.length ? fillAsks(listed, action.values) : null;
  if (filled && !filled.ok) return fail(filled.says);
  const app: CatalogueApp = filled?.ok ? { ...listed, ...(filled.url ? { url: filled.url } : {}), ...(filled.command ? { command: filled.command } : {}) } : listed;
  const current = await listedApp(app.id, ctx.paths.userFile);
  if (current && !current.catalogue) return fail(`An app called ${app.id} is already in your list. Remove it first.`);
  if (action.defaults) await setDefaults(ctx, app.id, action.defaults);
  if (app.signIn === 'key') {
    if (!action.key) return fail('Type the key first.');
    if (current) await removeUserServer(ctx.paths.userFile, app.id);
    await addUserServer(ctx.paths.userFile, { name: app.id, url: app.url!, token: action.key }, storeOf(ctx));
    const spec = (await listedApp(app.id, ctx.paths.userFile))!.spec;
    await approve(spec);
    await setDisabled(ctx, app.id, false);
    return connectSaved(ctx, spec, false);
  }
  if (app.signIn === 'own_client') {
    if (!action.clientId) return fail('Type the client id first.');
    await saveEntry(ctx, { name: app.id, url: app.url! });
    await setUserServerClientId(ctx.paths.userFile, app.id, action.clientId);
    const withClient = (await listedApp(app.id, ctx.paths.userFile))!.spec;
    await approve(withClient);
    await setDisabled(ctx, app.id, false);
    return connectSaved(ctx, withClient, true);
  }
  if (app.signIn === 'mac') {
    if (!app.command) return fail('That app has no program to start.');
    const spec = await saveEntry(ctx, { name: app.id, command: app.command.program, args: app.command.args });
    await approve(spec);
    await setDisabled(ctx, app.id, false);
    return connectSaved(ctx, spec, false);
  }
  const spec = await saveEntry(ctx, app.url !== undefined ? { name: app.id, url: app.url } : { name: app.id, command: app.command!.program, args: app.command!.args });
  await approve(spec);
  await setDisabled(ctx, app.id, false);
  return connectSaved(ctx, spec, app.signIn === 'browser');
}

async function setDisabled(ctx: PluginContext, id: string, disabled: boolean): Promise<void> {
  const listed = await listedApp(id, ctx.paths.userFile);
  if (listed && (listed.spec.disabled === true) !== disabled) await setUserServerDisabled(ctx.paths.userFile, id, disabled);
}

async function setDefaults(ctx: PluginContext, id: string, defaults: { read: Permission; write: Permission }): Promise<void> {
  await updatePermissions((store) => {
    store.apps[id] = { ...(store.apps[id] ?? {}), defaults: { read: defaults.read, write: defaults.write } };
  }, ctx.paths.permissionsFile);
}

/** The app's name from what the person typed: lowercase letters, digits and hyphens, starting with a letter. */
export function slugOf(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^[^a-z]+/, '').slice(0, 32).replace(/-+$/, '');
}

async function addApp(ctx: PluginContext, action: Extract<PluginAction, { do: 'add' }>): Promise<PluginAnswer> {
  const id = slugOf(action.name);
  if (!id || !parseMcpServerName(id)) return fail('Give the app a name with letters in it.');
  if (await listedApp(id, ctx.paths.userFile)) return fail('An app with that name is already in your list.');
  if (Boolean(action.url) === Boolean(action.command)) return fail('Give either an address or a command, not both.');
  if (action.key && !action.url) return fail('A key is for an address only.');
  let shape: NewServer;
  if (action.url) {
    let parsed: URL;
    try {
      parsed = new URL(action.url);
    } catch {
      return fail('That address is not a web address.');
    }
    const problem = remoteUrlProblem(parsed, 'user');
    if (problem) return fail(problem.reason);
    if (parsed.username || parsed.password) return fail('An address with a user name or password is not taken. Use a key instead.');
    shape = { name: id, url: action.url };
  } else {
    const [program, ...args] = action.command!.trim().split(/\s+/);
    const problem = program ? commandProblem(program) : 'Give the command to run.';
    if (problem) return fail(problem);
    shape = { name: id, command: program!, args };
  }
  if (action.key) await addUserServer(ctx.paths.userFile, { ...shape, token: action.key }, storeOf(ctx));
  else await addUserServer(ctx.paths.userFile, shape, storeOf(ctx));
  const spec = (await listedApp(id, ctx.paths.userFile))!.spec;
  await approve(spec);
  // An address app is listed first; only an app that asks for a sign-in gets the browser sign-in (connectSaved).
  return connectSaved(ctx, spec, false);
}

async function requireListed(ctx: PluginContext, id: string): Promise<ListedApp | PluginAnswer> {
  const listed = await listedApp(id, ctx.paths.userFile);
  return listed ?? fail('That app is not in your list.');
}

const isAnswer = (value: ListedApp | PluginAnswer): value is PluginAnswer => 'ok' in value;

async function checkApp(ctx: PluginContext, id: string): Promise<PluginAnswer> {
  const listed = await requireListed(ctx, id);
  if (isAnswer(listed)) return listed;
  if (listed.spec.disabled) return fail('Turn it on first, then check it.');
  await checkNow(ctx, listed.spec);
  return answer(ctx);
}

async function signOutApp(ctx: PluginContext, spec: McpServerSpec): Promise<void> {
  if (spec.transport !== 'http') return;
  const store = storeOf(ctx);
  const key = await signInKeyOf(store, spec);
  await signOutOfServer({ serverUrl: spec.url, store, key, fetchFn: ctx.fetch ?? createPinnedFetch({ loopback: true }) }).catch(() => undefined);
  await moveFolderSignInsAway(store, spec.name, spec.url);
}

async function turnApp(ctx: PluginContext, id: string, on: boolean): Promise<PluginAnswer> {
  const listed = await requireListed(ctx, id);
  if (isAnswer(listed)) return listed;
  await setUserServerDisabled(ctx.paths.userFile, id, !on);
  if (!on) {
    await setState(ctx, id, 'off', 'Turned off. No agent can use it.');
    return answer(ctx);
  }
  const fresh = (await listedApp(id, ctx.paths.userFile))!;
  await checkNow(ctx, fresh.spec);
  return answer(ctx);
}

async function agentApp(ctx: PluginContext, id: string, agent: 'code' | 'tic', on: boolean): Promise<PluginAnswer> {
  const listed = await requireListed(ctx, id);
  if (isAnswer(listed)) return listed;
  await updatePermissions((store) => {
    const agents = { ...DEFAULT_AGENTS, ...(store.apps[id]?.agents ?? {}) };
    store.apps[id] = { ...(store.apps[id] ?? {}), agents: { ...agents, [agent]: on } };
  }, ctx.paths.permissionsFile);
  return answer(ctx);
}

async function permissionApp(ctx: PluginContext, id: string, tool: string, permission: Permission): Promise<PluginAnswer> {
  const listed = await requireListed(ctx, id);
  if (isAnswer(listed)) return listed;
  const state = await readState(ctx.paths.stateFile);
  const cached = state.apps[id]?.tools.find((item) => item.name === tool);
  if (!cached) return fail('That tool is not in the last list. Check the app first.');
  const perms = await readPermissions(ctx.paths.permissionsFile);
  const money = listed.catalogue?.money === true;
  const alwaysAsks = resolvePermission({ kind: cached.kind, money, defaults: defaultsOf(perms, id), changed: false, off: false }).alwaysAsks;
  if (alwaysAsks && permission === 'allow') return fail('This always asks, so it cannot be set to allow.');
  await updatePermissions((store) => {
    const current = store.apps[id] ?? {};
    store.apps[id] = { ...current, tools: { ...(current.tools ?? {}), [tool]: permission } };
  }, ctx.paths.permissionsFile);
  // Choosing a permission is the person seeing the tool: a new or changed tool is accepted as it now is.
  const pins = await getMcpToolPins(EVERY_PROJECT, id, 'user', mcpServerFingerprint(listed.spec));
  if (changedIn(pins, cached)) await setMcpToolPins(EVERY_PROJECT, id, { [tool]: cached.pin }, { merge: true, scope: 'user', fingerprint: mcpServerFingerprint(listed.spec) });
  return answer(ctx);
}

async function disconnectApp(ctx: PluginContext, id: string): Promise<PluginAnswer> {
  const listed = await requireListed(ctx, id);
  if (isAnswer(listed)) return listed;
  cancelSignIn(id);
  await signOutApp(ctx, listed.spec);
  await revokeMcpServerApproval(EVERY_PROJECT, id);
  await setDisabled(ctx, id, true);
  await setState(ctx, id, 'off', 'Signed out. Press Connect to use it again.');
  return answer(ctx);
}

async function reconnectApp(ctx: PluginContext, id: string): Promise<PluginAnswer> {
  const listed = await requireListed(ctx, id);
  if (isAnswer(listed)) return listed;
  await setDisabled(ctx, id, false);
  const fresh = (await listedApp(id, ctx.paths.userFile))!;
  await approve(fresh.spec);
  const browser = fresh.catalogue ? fresh.catalogue.signIn === 'browser' : fresh.spec.transport === 'http';
  return connectSaved(ctx, fresh.spec, browser);
}

async function removeApp(ctx: PluginContext, id: string): Promise<PluginAnswer> {
  const listed = await listedApp(id, ctx.paths.userFile);
  cancelSignIn(id);
  if (listed) await signOutApp(ctx, listed.spec);
  const store = storeOf(ctx);
  await store.clear(personSignInKey(id));
  if (listed?.spec.transport === 'http') await moveFolderSignInsAway(store, id, listed.spec.url);
  await forgetSecret(store, id);
  await revokeMcpServerApproval(EVERY_PROJECT, id);
  if (listed) await removeUserServer(ctx.paths.userFile, id).catch(() => undefined);
  await updatePermissions((perms) => {
    delete perms.apps[id];
  }, ctx.paths.permissionsFile);
  await updateState((state) => {
    delete state.apps[id];
  }, ctx.paths.stateFile);
  return answer(ctx);
}

async function run(ctx: PluginContext, action: PluginAction): Promise<PluginAnswer> {
  switch (action.do) {
    case 'connect': return connectApp(ctx, action);
    case 'add': return addApp(ctx, action);
    case 'check': return checkApp(ctx, action.id);
    case 'turn': return turnApp(ctx, action.id, action.on);
    case 'agent': return agentApp(ctx, action.id, action.agent, action.on);
    case 'defaults': {
      const listed = await requireListed(ctx, action.id);
      if (isAnswer(listed)) return listed;
      await setDefaults(ctx, action.id, action.defaults);
      return answer(ctx);
    }
    case 'permission': return permissionApp(ctx, action.id, action.tool, action.permission);
    case 'reconnect': return reconnectApp(ctx, action.id);
    case 'disconnect': return disconnectApp(ctx, action.id);
    case 'remove': return removeApp(ctx, action.id);
  }
}

/** One action per app at a time: a second press of the same app waits for the first, then reads its result. */
const queues = new Map<string, Promise<unknown>>();

/** Answers a Plugins page action. Failures give one plain line, never a stack or a value. */
export async function actWith(ctx: PluginContext, action: PluginAction): Promise<PluginAnswer> {
  const id = action.do === 'add' ? slugOf(action.name) : action.id;
  const prior = queues.get(id) ?? Promise.resolve();
  const next = prior.catch(() => undefined).then(() => run(ctx, action).catch((error: unknown): PluginAnswer => {
    // The person gets one plain line; why it happened goes to the server's log, without any key.
    console.warn(`[plugins] ${action.do} ${id} failed: ${reasonOf(error)}`);
    return fail(FAILED);
  }));
  queues.set(id, next);
  try {
    return await next;
  } finally {
    if (queues.get(id) === next) queues.delete(id);
    // Whatever the action did, a list of the apps made before it may be out of date.
    notePluginsChanged();
  }
}

export const act = (action: PluginAction, over: Partial<PluginContext> = {}): Promise<PluginAnswer> => actWith(defaultContext(over), action);

export type { ListedApp };
