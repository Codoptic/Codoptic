/**
 * Carries out what Codoptic on this computer asks, only in tabs of the "Codoptic" group. It talks to one program,
 * the local Codoptic helper the browser starts for this extension alone; web pages and other extensions cannot reach it.
 */
importScripts('redact.js', 'pointPicture.js', 'pointCollect.js');
const rules = self.CodopticRedact;
const PICK_PICTURE_MAX = 400_000;
const HOST = 'com.codoptic.bridge';
const GROUP = 'Codoptic';
/** Several runs share the group, so this only stops one that opens tabs without end. */
const MAX_TABS = 40;
let port = null;
let status = 'offline';
/** Why the helper last went away, and how long to wait before the next try. */
let why = '';
let wait = 500;
const attached = new Set();
const dialogs = new Map();
/** Tabs being shown in Codoptic, and tabs whose page is tested through the relay. */
const casting = new Map();
const relayed = new Set();
const logs = new Map();
/** Windows a page of ours opened. A pop-up window cannot be in a tab group, so they are remembered instead. */
const popups = new Set();
const expected = new Map();
/** Which tabs a tab opened since it was last asked. */
const openedBy = new Map();
/** What the agent said to answer when its own next step makes the page ask, files the page gave, and file choosers it opened. */
const answers = new Map();
const downloads = new Map();
const choosers = new Set();
/** When the person last used a tab through Codoptic, and a box the page has put up to them there. */
const hands = new Map();
const asking = new Set();
/** One thing at a time in a tab, so the person's click and the agent's never mix into each other. */
const queues = new Map();
/** The one tab being recorded for "Show Tic how": its timer, and the address of the page it is on. */
const RECORD_MS = 10 * 60_000;
const recording = new Map();
/** The one tab being pointed at, with Codoptic: where its window is, for the picture. */
const pointing = new Map();
function inTurn(tabId, work) {
  const mine = (queues.get(tabId) ?? Promise.resolve()).then(work, work);
  queues.set(tabId, mine.catch(() => undefined));
  return mine;
}

const paused = async () => Boolean((await chrome.storage.local.get('paused')).paused);
const fail = (code, message) => Object.assign(new Error(message), { code });

async function hello() {
  let { profile } = await chrome.storage.local.get('profile');
  if (!profile) await chrome.storage.local.set({ profile: (profile = crypto.randomUUID()) });
  const brands = (navigator.userAgentData?.brands ?? []).map((b) => b.brand);
  const browser = brands.includes('Microsoft Edge') ? 'edge' : brands.includes('Brave') ? 'brave' : brands.includes('Google Chrome') ? 'chrome' : 'other';
  const version = navigator.userAgentData?.brands?.find((b) => b.brand === 'Chromium')?.version ?? '';
  return { event: 'hello', browser, version, profile, extension: chrome.runtime.getManifest().version, paused: await paused() };
}

function connect() {
  if (port) return;
  try { port = chrome.runtime.connectNative(HOST); } catch { return; }
  port.onMessage.addListener(async (message) => {
    if (message.host) {
      wait = 500;
      why = '';
      status = message.host;
      badge();
      if (status === 'online') port?.postMessage(await hello());
      return;
    }
    const reply = (body) => port?.postMessage({ id: message.id, ...body });
    try { reply({ result: await run(message.method, message.params ?? {}) }); }
    catch (error) { reply({ error: { code: error.code ?? 'failed', message: String(error.message ?? error).slice(0, 300) } }); }
  });
  port.onDisconnect.addListener(() => {
    // Not set up yet, or the browser is still starting. Tried again soon, then less often; the alarm goes on once this worker sleeps.
    why = chrome.runtime.lastError?.message ?? '';
    port = null;
    for (const id of [...recording.keys()]) void stopRecording(id, 'bridge');
    setTimeout(connect, wait);
    wait = Math.min(wait * 2, 30_000);
    status = 'offline';
    badge();
  });
}

async function badge() {
  const off = await paused();
  await chrome.action.setBadgeText({ text: off ? 'II' : status === 'online' ? '' : '!' });
  await chrome.action.setBadgeBackgroundColor({ color: off ? '#b45309' : '#64748b' });
}

async function groupIn(windowId) {
  const all = await chrome.tabGroups.query({ title: GROUP });
  return all.find((g) => g.windowId === windowId) ?? all[0] ?? null;
}
async function join(tab) {
  const group = await groupIn(tab.windowId);
  // A tab in another window's group would be moved there, so a window without one gets its own.
  const groupId = await chrome.tabs.group({ tabIds: [tab.id], ...(group?.windowId === tab.windowId ? { groupId: group.id } : { createProperties: { windowId: tab.windowId } }) });
  await chrome.tabGroups.update(groupId, { title: GROUP, color: 'blue' });
}
async function ours() {
  const groups = new Set((await chrome.tabGroups.query({ title: GROUP })).map((g) => g.id));
  return (await chrome.tabs.query({})).filter((tab) => groups.has(tab.groupId) || popups.has(tab.id));
}
/** A page of ours opened a tab or a window: it belongs to the same work. */
const blank = (url) => !url || url === 'about:blank';
async function adopt(tab) {
  const window = await chrome.windows.get(tab.windowId).catch(() => null);
  if (!window) return;
  if (window.type === 'normal') await join(tab).catch(() => undefined);
  else popups.add(tab.id);
}
chrome.tabs.onCreated.addListener(async (tab) => {
  const live = () => [...expected.values()].some((at) => at.until > Date.now());
  // A new tab often does not say yet where it goes, and only the address tells whose it is.
  for (let i = 0; i < 20 && tab && blank(tab.pendingUrl) && blank(tab.url) && tab.openerTabId === undefined && live() && ![...expected.values()].some((at) => blank(at.url)); i += 1) {
    await new Promise((r) => setTimeout(r, 60));
    tab = await chrome.tabs.get(tab.id).catch(() => null);
  }
  if (!tab) return;
  const from = [...expected].find(([, at]) => at.until > Date.now() && [tab.pendingUrl, tab.url].some((url) => blank(url) ? blank(at.url) : url === at.url));
  const opener = tab.openerTabId !== undefined && attached.has(tab.openerTabId);
  if (!from && !opener) return;
  // Said before anything is waited for, so that the step that opened it hears of it.
  const by = from ? from[0] : tab.openerTabId;
  openedBy.set(by, [...(openedBy.get(by) ?? []), tab.id]);
  expected.delete(by);
  await adopt(tab);
});
chrome.tabs.onRemoved.addListener((tabId) => { if (pointing.delete(tabId)) port?.postMessage({ event: 'pointStopped', tabId, why: 'closed' }); popups.delete(tabId); for (const kept of [downloads, choosers, answers, hands, asking, openedBy, expected, dialogs, logs, queues]) kept.delete(tabId); });
/** The tab, if it is still in the group and shows a web page. Everything that touches a page goes through here. */
async function mine(tabId) {
  const tab = (await ours()).find((t) => t.id === tabId);
  if (!tab) throw fail('noTab', 'That tab is closed, or is no longer in the Codoptic group.');
  if (!/^https?:/.test(tab.url || tab.pendingUrl || '')) throw fail('notWeb', 'That tab does not show a web page.');
  return tab;
}
const brief = (tab) => ({ tabId: tab.id, url: tab.url || tab.pendingUrl || '', title: tab.title ?? '' });

async function loaded(tabId, ms = 20_000) {
  const until = Date.now() + ms;
  await new Promise((r) => setTimeout(r, 150));
  while (Date.now() < until) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete') return tab;
    await new Promise((r) => setTimeout(r, 150));
  }
  return chrome.tabs.get(tabId);
}

async function inPage(tabId, name, args, frameId) {
  const target = frameId === undefined ? { tabId, allFrames: true } : { tabId, frameIds: [frameId] };
  return within(15_000, 'The page is not responding.', (async () => {
    await chrome.scripting.executeScript({ target, files: ['page.js'] });
    return chrome.scripting.executeScript({ target, func: (n, a) => globalThis.__codopticPage(n, ...a), args: [name, args] });
  })());
}
/** A page that hangs must not hold up everything asked of its tab after it. */
function within(ms, message, work) {
  let timer;
  return Promise.race([work, new Promise((_, no) => { timer = setTimeout(() => no(fail('timeout', message)), ms); })]).finally(() => clearTimeout(timer));
}
/** "e5" is in the page itself; "f12e5" is in frame 12. */
function split(ref) {
  if (/^text=./.test(ref ?? '')) return { frameId: 0, ref: ref.slice(0, 200) };
  const m = /^(?:f(\d+))?(e\d+)$/.exec(ref ?? '');
  if (!m) throw fail('badRef', 'Use a reference from the last read, such as e5.');
  return { frameId: Number(m[1] ?? 0), ref: m[2] };
}

/** The live view and the agent can both need a fresh tab at once; the browser hands it over only once. */
const attaching = new Map();
function attach(tabId) {
  if (attaching.has(tabId)) return attaching.get(tabId);
  if (attached.has(tabId)) return Promise.resolve();
  const work = takeOver(tabId).finally(() => attaching.delete(tabId));
  attaching.set(tabId, work);
  return work;
}
async function takeOver(tabId) {
  await chrome.debugger.attach({ tabId }, '1.3').catch((error) => { throw fail('busy', `The browser would not hand over that tab: ${error.message}. Developer tools or another extension may be using it.`); });
  attached.add(tabId);
  try {
    await cdp(tabId, 'Page.enable');
    // The tab stays in the background; the page is told it has focus so that menus and fields behave.
    await cdp(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true });
  } catch (error) {
    await release(tabId);
    throw error;
  }
}
const CAST = { format: 'jpeg', quality: 60, maxWidth: 1440, maxHeight: 1440 };
async function startCast(tabId, everyMs) {
  await attach(tabId);
  casting.set(tabId, { everyMs, at: 0 });
  await cdp(tabId, 'Page.startScreencast', CAST);
  expectPicture(tabId);
}
/**
 * A start and a new page each bring a picture at once. When a stream begins while a page is changing, the browser can count it
 * as running and send nothing, so what did not come is asked for again. Only after a pause: touching the stream during the
 * change itself is what breaks it, in Edge for good.
 */
async function expectPicture(tabId) {
  const cast = casting.get(tabId);
  if (!cast) return;
  const mine = (cast.expected = (cast.expected ?? 0) + 1);
  const since = cast.pictures ?? 0;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
    if (casting.get(tabId) !== cast || cast.expected !== mine || (cast.pictures ?? 0) > since) return;
    if (attempt % 2) await cdp(tabId, 'Page.stopScreencast').catch(() => undefined);
    if (casting.get(tabId) === cast) await cdp(tabId, 'Page.startScreencast', CAST).catch(() => undefined);
  }
}
const cdp = (tabId, method, params) => within(10_000, `The browser did not answer (${method}).`, chrome.debugger.sendCommand({ tabId }, method, params));
/** Codoptic is told, so that it asks again when there is something to show. */
const castGone = (tabId) => { if (casting.delete(tabId)) port?.postMessage({ event: 'castGone', tabId }); };
async function release(tabId) {
  castGone(tabId);
  relayed.delete(tabId);
  if (!attached.delete(tabId)) return;
  await chrome.debugger.detach({ tabId }).catch(() => undefined);
}
chrome.debugger.onDetach.addListener(async ({ tabId }, reason) => {
  attached.delete(tabId);
  castGone(tabId);
  if (relayed.delete(tabId)) port?.postMessage({ event: 'cdpGone', tabId });
  // Cancel on the browser's own bar means stop, not "try again".
  if (reason === 'canceled_by_user') await setPaused(true);
});
/** A picture of the tab. The next one is asked for only after a pause, which keeps the rate and the load down. */
function frame(tabId, params) {
  const cast = casting.get(tabId);
  const wait = cast ? Math.max(0, cast.at + cast.everyMs - Date.now()) : 0;
  if (cast) {
    const m = params.metadata;
    port?.postMessage({ event: 'frame', tabId, data: params.data, width: m.deviceWidth, height: m.deviceHeight, top: m.offsetTop });
    cast.at = Date.now() + wait;
    cast.pictures = (cast.pictures ?? 0) + 1;
  }
  setTimeout(() => chrome.debugger.sendCommand({ tabId }, 'Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => undefined), wait);
}
function heard(tabId, method, params) {
  const log = logs.get(tabId);
  if (!log) return;
  let line = '';
  if (method === 'Runtime.consoleAPICalled') line = `[${params.type}] ${params.args.map((a) => a.value ?? a.description ?? a.type).join(' ')}`;
  else if (method === 'Runtime.exceptionThrown') line = `[uncaught] ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}`;
  else if (method === 'Log.entryAdded') line = `[${params.entry.level}] ${params.entry.text} ${params.entry.url ?? ''}`;
  if (line) log.push(line.slice(0, 500));
  if (log.length > 200) log.shift();
}
chrome.debugger.onEvent.addListener(({ tabId, sessionId }, method, params) => {
  if (method === 'Page.screencastFrame') return frame(tabId, params);
  if (method === 'Page.frameNavigated' && !params.frame.parentId && casting.has(tabId)) expectPicture(tabId);
  if (relayed.has(tabId)) return void port?.postMessage({ event: 'cdp', tabId, sessionId, method, params });
  heard(tabId, method, params);
  if (method === 'Page.javascriptDialogClosed' && asking.delete(tabId)) return void port?.postMessage({ event: 'dialogGone', tabId });
  if (method === 'Page.windowOpen') return void expected.set(tabId, { url: params.url, until: Date.now() + 3_000 });
  if (method === 'Page.fileChooserOpened') return void choosers.add(tabId);
  if (method === 'Input.dragIntercepted') return void dragged.get(tabId)?.(params.data);
  if (method === 'Page.downloadWillBegin') {
    const list = downloads.get(tabId) ?? [];
    downloads.set(tabId, [...list, { guid: params.guid, url: params.url, name: params.suggestedFilename, state: 'started' }].slice(-5));
    return;
  }
  if (method === 'Page.downloadProgress') {
    const file = downloads.get(tabId)?.find((one) => one.guid === params.guid);
    if (file) Object.assign(file, { state: params.state === 'inProgress' ? 'started' : params.state, size: params.receivedBytes });
    return;
  }
  if (method !== 'Page.javascriptDialogOpening') return;
  // "Are you sure?" is answered no and reported, unless the step just agreed to was to say yes. Leaving a page with unsaved work is never that.
  // The person's own click brought it up, so it is theirs to answer, wherever they are watching from.
  if (params.type !== 'beforeunload' && Date.now() - (hands.get(tabId) ?? 0) < 3_000) {
    asking.add(tabId);
    port?.postMessage({ event: 'dialog', tabId, kind: params.type, message: String(params.message).slice(0, 500), value: String(params.defaultPrompt ?? '').slice(0, 500) });
    return;
  }
  let yes = params.type !== 'beforeunload' && answers.get(tabId);
  // Agreed to for one question, in its own words: another one is not that.
  if (yes?.only !== undefined && yes.only !== String(params.message).slice(0, 300)) yes = null;
  if (yes) answers.delete(tabId);
  const accept = params.type === 'alert' || Boolean(yes);
  dialogs.set(tabId, `${params.type}: ${String(params.message).slice(0, 300)}${params.type === 'alert' ? '' : accept ? ' (answered OK)' : ' (answered Cancel)'}`);
  chrome.debugger.sendCommand({ tabId }, 'Page.handleJavaScriptDialog', { accept, ...(accept && params.type === 'prompt' ? { promptText: yes.text ?? '' } : {}) }).catch(() => undefined);
});

const dragged = new Map();
/**
 * A frame of another site cannot tell where it sits, so it calls out and the page around it, which knows the caller, answers
 * for it. Level by level up to the window.
 */
async function placed(tabId, frameId, found) {
  let at = { ...found, frameId };
  for (let level = 0; level < 4 && !at.placed; level += 1) {
    const once = crypto.randomUUID();
    await inPage(tabId, 'callOut', [once], at.frameId);
    await new Promise((r) => setTimeout(r, 30));
    const answer = (await inPage(tabId, 'placeOf', [once, at.x, at.y])).find((frame) => frame.result && !frame.result.none);
    if (!answer) return found;
    if (answer.result.error) return { ...found, error: answer.result.error };
    at = { x: answer.result.x, y: answer.result.y, placed: answer.result.placed, covered: at.covered ?? answer.result.covered, frameId: answer.frameId };
  }
  return { ...found, x: at.x, y: at.y, covered: at.covered, placed: Boolean(at.placed), inner: { x: found.x, y: found.y } };
}
/** Steps that may open a file chooser: it is caught, or it would come up on the person's screen and wait. */
async function withChooserCaught(tabId, work) {
  // A page that hangs answers nothing; the step itself finds that out and says so.
  await within(1_500, '', cdp(tabId, 'Page.setInterceptFileChooserDialog', { enabled: true })).catch(() => undefined);
  let went = false;
  try { const result = await work(); went = !result?.error; return result; } finally {
    if (!went) answers.delete(tabId);
    setTimeout(() => attached.has(tabId) && cdp(tabId, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => undefined), 700);
  }
}

const KEYS = { Enter: [13, '\r'], Tab: [9], Escape: [27], Backspace: [8], Delete: [46], ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39], Home: [36], End: [35], PageUp: [33], PageDown: [34], Space: [32, ' '] };
const HELD = { alt: 1, option: 1, ctrl: 2, control: 2, cmd: 4, command: 4, meta: 4, shift: 8 };
/** What macOS does for these is asked for by name: the key alone does nothing in a page. */
const EDITS = { 'cmd+a': 'selectAll', 'cmd+z': 'undo', 'cmd+shift+z': 'redo' };
function parseKey(combo) {
  const parts = String(combo).split('+').map((part) => part.trim()).filter(Boolean);
  const last = parts.pop() ?? '';
  let modifiers = 0;
  for (const part of parts) {
    if (!HELD[part.toLowerCase()]) return null;
    modifiers |= HELD[part.toLowerCase()];
  }
  const name = Object.keys(KEYS).find((key) => key.toLowerCase() === last.toLowerCase());
  if (name) return { modifiers, key: name === 'Space' ? ' ' : name, code: name, vk: KEYS[name][0], text: modifiers & ~8 ? undefined : KEYS[name][1] };
  if (!/^[a-z0-9]$/i.test(last)) return null;
  const typed = modifiers & 8 ? last.toUpperCase() : last;
  return { modifiers, key: typed, code: /\d/.test(last) ? `Digit${last}` : `Key${last.toUpperCase()}`, vk: last.toUpperCase().charCodeAt(0), text: modifiers & ~8 ? undefined : typed, commands: EDITS[[...parts.map((part) => part.toLowerCase()), last.toLowerCase()].join('+')] };
}
async function pressKey(tabId, at) {
  const base = { key: at.key, code: at.code, windowsVirtualKeyCode: at.vk, modifiers: at.modifiers };
  await cdp(tabId, 'Input.dispatchKeyEvent', { type: at.text ? 'keyDown' : 'rawKeyDown', ...base, ...(at.text ? { text: at.text } : {}), ...(at.commands ? { commands: [at.commands] } : {}) });
  await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}
/** What a page test may not ask the browser for: other tabs, other sites' cookies, and the browser itself. */
const REFUSED = /^(Browser|Storage|SystemInfo|IO|Tethering|Extensions|Autofill)\.|^Target\.(?!setAutoAttach$|getTargetInfo$|detachFromTarget$)|^Network\.(getAllCookies|getCookies|setCookies?|deleteCookies|clearBrowser\w+|loadNetworkResource)$|^Page\.(setDownloadBehavior|startScreencast|stopScreencast|screencastFrameAck)$|^Page\.getCookies$|^(DOMStorage|IndexedDB|CacheStorage)\.|^DOM\.setFileInputFiles$/;

const methods = {
  async tabs() { return (await ours()).map(brief); },
  async open({ url, tabId }) {
    if (!/^https?:/.test(url)) throw fail('notWeb', 'Only web addresses can be opened.');
    let tab;
    if (tabId !== undefined) {
      await mine(tabId);
      tab = await chrome.tabs.update(tabId, { url });
    } else {
      if ((await ours()).length >= MAX_TABS) throw fail('tooMany', `There are already ${MAX_TABS} tabs in the Codoptic group. Close one first.`);
      const group = (await chrome.tabGroups.query({ title: GROUP }))[0];
      const normal = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
      const windowId = group?.windowId ?? normal?.id;
      tab = windowId === undefined ? (await chrome.windows.create({ url, focused: false })).tabs[0] : await chrome.tabs.create({ url, active: false, windowId });
      await join(tab);
    }
    return brief(await loaded(tab.id));
  },
  async page({ tabId, name, args = [], ref }) {
    await mine(tabId);
    if (name === 'personCheck') {
      const frames = (await inPage(tabId, name, args)).filter((f) => f.result);
      return { ...frames.find((f) => f.frameId === 0)?.result, secrets: frames.some((f) => f.result.secrets) };
    }
    if (name === 'read' || name === 'focused') {
      const frames = await inPage(tabId, name, args);
      return frames.filter((f) => f.result).sort((a, b) => a.frameId - b.frameId).map((f) => ({ frameId: f.frameId, ...f.result }));
    }
    // A page in the background is told it is on show only while it is attached; until then it never hears that it was scrolled.
    if (name === 'scroll' || name === 'scrollIn') await attach(tabId);
    const at = ref === undefined ? { frameId: 0 } : split(ref);
    const [frame] = await inPage(tabId, name, ref === undefined ? args : [at.ref, ...args], at.frameId);
    if (!frame?.result) throw fail('failed', 'The page did not answer.');
    if (name === 'locate' && !frame.result.error && frame.result.placed === false) return placed(tabId, at.frameId, frame.result);
    return frame.result;
  },
  async pointer({ tabId, ref, x, y, submits, leads, button = 'left', count = 1, hover = false, spot, accept }) {
    await mine(tabId);
    await attach(tabId);
    return inTurn(tabId, () => withChooserCaught(tabId, async () => {
    hands.delete(tabId);
    if (accept) answers.set(tabId, accept);
    const { frameId } = split(ref);
    if (frameId) await inPage(tabId, 'pointerAt', [true], frameId);
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    // A page sees the pointer arrive and can put something else there, so it is looked at again right before the press.
    const now = await methods.page({ tabId, name: 'locate', ref, args: spot ? [spot] : [] });
    if (now.error) return { error: now.error };
    if (now.placed === false) return { error: 'moved' };
    if (frameId && now.inner) {
      // The page around the frame said where it is. The frame itself has to have felt the pointer there, or the press would land elsewhere.
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: now.x, y: now.y });
      let felt = null;
      for (let i = 0; i < 10 && !felt; i += 1) { await new Promise((r) => setTimeout(r, 40)); felt = (await inPage(tabId, 'pointerAt', [false], frameId))[0]?.result?.at; }
      if (!felt || Math.abs(felt.x - now.inner.x) > 3 || Math.abs(felt.y - now.inner.y) > 3) return { error: 'moved' };
    }
    if (now.covered) return { error: 'covered' };
    if ((submits !== undefined && now.submits !== submits) || (leads !== undefined && now.leads !== leads)) return { error: 'changed' };
    if (hover) return { ok: true };
    for (let clickCount = 1; clickCount <= count; clickCount += 1) {
      const at = { x: now.x, y: now.y, button, clickCount };
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
    }
    return { ok: true };
    }));
  },
  /** From one control to another, in steps, as a hand moves it. */
  /** A slider the page drew: held, moved and let go where the value lies, then nudged with the arrow keys if it is a step off. */
  async slide({ tabId, ref, value }) {
    await mine(tabId);
    await attach(tabId);
    return inTurn(tabId, async () => {
      const mouse = (type, at, more) => cdp(tabId, 'Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1, ...more });
      const first = await methods.page({ tabId, name: 'track', ref, args: [value] });
      if (first.error) return first;
      if (!first.top) return { error: 'inFrame' };
      const under = await methods.page({ tabId, name: 'locate', ref });
      if (under.error || under.covered) return { error: under.error ?? 'covered' };
      await mouse('mouseMoved', first.from, { button: 'none' });
      await mouse('mousePressed', first.from, { buttons: 1 });
      for (let i = 1; i <= 6; i += 1) await mouse('mouseMoved', { x: first.from.x + ((first.to.x - first.from.x) * i) / 6, y: first.from.y + ((first.to.y - first.from.y) * i) / 6 }, { buttons: 1 });
      await mouse('mouseReleased', first.to);
      await new Promise((r) => setTimeout(r, 80));
      let now = (await methods.page({ tabId, name: 'track', ref, args: [value] })).now;
      if (now !== undefined && now !== value) {
        if ((await methods.page({ tabId, name: 'focus', ref })).ok) for (let i = 0; i < 12 && now !== value; i += 1) {
          await pressKey(tabId, parseKey(now < value ? 'ArrowRight' : 'ArrowLeft'));
          await new Promise((r) => setTimeout(r, 30));
          const next = (await methods.page({ tabId, name: 'track', ref, args: [value] })).now;
          if (next === now || (next - value) * (now - value) < 0) { now = next; break; }
          now = next;
        }
      }
      return { ok: true, now };
    });
  },
  async drag({ tabId, from, to, spot }) {
    await mine(tabId);
    await attach(tabId);
    return inTurn(tabId, async () => {
      const end = await methods.page({ tabId, name: 'locate', ref: to, args: spot ? [spot] : [] });
      const start = await methods.page({ tabId, name: 'locate', ref: from });
      // Bringing the first into view can move the second, so it is measured again without scrolling.
      const now = await methods.page({ tabId, name: 'where', ref: to, args: spot ? [spot] : [] });
      for (const at of [start, end, now]) if (at.error) return { error: at.error };
      if (start.covered) return { error: 'covered' };
      // Measured inside a frame, these are not places in the window: the press would land on something else.
      if (split(from).frameId || split(to).frameId) return { error: 'inFrame' };
      if (!now.inView) return { error: 'apart' };
      const move = (x, y, buttons) => cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: buttons ? 'left' : 'none', buttons });
      await move(start.x, start.y, 0);
      // A part the browser itself drags would otherwise take hold of the person's own mouse. It is caught, and dropped here instead.
      let load = null;
      dragged.set(tabId, (data) => { load = data; });
      try {
        if (start.drags) await cdp(tabId, 'Input.setInterceptDrags', { enabled: true });
        await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x, y: start.y, button: 'left', buttons: 1, clickCount: 1 });
        for (let i = 1; i <= 12 && !load; i += 1) await move(start.x + ((now.x - start.x) * i) / 12, start.y + ((now.y - start.y) * i) / 12, 1);
        if (start.drags) for (let i = 0; i < 10 && !load; i += 1) await new Promise((r) => setTimeout(r, 30));
        if (load) for (const type of ['dragEnter', 'dragOver', 'dragOver', 'drop']) await cdp(tabId, 'Input.dispatchDragEvent', { type, x: now.x, y: now.y, data: load });
      } finally {
        dragged.delete(tabId);
        if (start.drags) await cdp(tabId, 'Input.setInterceptDrags', { enabled: false }).catch(() => undefined);
        await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: now.x, y: now.y, button: 'left', clickCount: 1 });
      }
      return { ok: true };
    });
  },
  async text({ tabId, text, ref }) {
    await mine(tabId);
    await attach(tabId);
    return inTurn(tabId, async () => {
      // The page may have moved the cursor since the field was selected.
      const ready = ref === undefined ? {} : await methods.page({ tabId, name: 'holds', ref });
      if (ready.error) return { error: ready.error };
      await cdp(tabId, 'Input.insertText', { text });
      return { ok: true };
    });
  },
  async key({ tabId, key, accept }) {
    const at = parseKey(key);
    if (!at) throw fail('badKey', `Keys: ${Object.keys(KEYS).join(', ')}, a letter or digit, with cmd, ctrl, alt or shift in front, such as cmd+a.`);
    // The clipboard is the person's: copying from it would show the agent what they last copied.
    if (at.modifiers & 6 && /^[cvx]$/i.test(at.key)) throw fail('badKey', 'Copy, cut and paste use the person\'s own clipboard. Read the text and type it instead.');
    await mine(tabId);
    await attach(tabId);
    return inTurn(tabId, () => withChooserCaught(tabId, async () => { hands.delete(tabId); if (accept) answers.set(tabId, accept); await pressKey(tabId, at); return { ok: true }; }));
  },
  async back({ tabId, forward }) {
    await mine(tabId);
    await (forward ? chrome.tabs.goForward(tabId) : chrome.tabs.goBack(tabId)).catch(() => { throw fail('noHistory', forward ? 'There is no next page.' : 'There is no page before this one.'); });
    return brief(await loaded(tabId));
  },
  /** The page at another size, as on a phone. No width puts it back. */
  async size({ tabId, width, height }) {
    await mine(tabId);
    await attach(tabId);
    if (!width) await cdp(tabId, 'Emulation.clearDeviceMetricsOverride');
    else await cdp(tabId, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false });
    return { ok: true };
  },
  async console({ tabId }) {
    await mine(tabId);
    await attach(tabId);
    if (!logs.has(tabId)) {
      logs.set(tabId, []);
      await cdp(tabId, 'Runtime.enable');
      await cdp(tabId, 'Log.enable');
      await new Promise((r) => setTimeout(r, 300));
    }
    return { lines: logs.get(tabId) };
  },
  /** Shows the tab in Codoptic while somebody is looking, and stops when nobody is. */
  async cast({ tabId, on, everyMs = 80 }) {
    if (!on) {
      if (casting.delete(tabId) && attached.has(tabId)) await cdp(tabId, 'Page.stopScreencast').catch(() => undefined);
      return { ok: true };
    }
    await mine(tabId);
    await startCast(tabId, everyMs);
    return { ok: true };
  },
  /** The person using the page through Codoptic. Their own hands, so nothing here is refused for being private. */
  async person({ tabId, kind, x, y, dx, dy, button = 'left', count = 1, text, key, held = 0, caret, ok }) {
    await mine(tabId);
    await attach(tabId);
    if (kind === 'answer') {
      if (!asking.delete(tabId)) return { ok: true };
      await chrome.debugger.sendCommand({ tabId }, 'Page.handleJavaScriptDialog', { accept: ok === true, ...(ok && text !== undefined ? { promptText: text } : {}) });
      return { ok: true };
    }
    // The page stands still until its box is answered.
    if (asking.has(tabId)) return { ok: true };
    return inTurn(tabId, async () => {
      if (kind !== 'move') hands.set(tabId, Date.now());
      // A click that brings up a box is only over once the box is answered, and the person has to see it first.
      const orBox = (done) => { let timer; return Promise.race([done, new Promise((ok) => { timer = setInterval(() => asking.has(tabId) && ok(), 50); })]).finally(() => clearInterval(timer)); };
      const mouse = (type, more) => { const sent = cdp(tabId, 'Input.dispatchMouseEvent', { type, x, y, modifiers: held, ...more }); sent.catch(() => undefined); return orBox(sent); };
      if (kind === 'move') await mouse('mouseMoved', { button: 'none' });
      else if (kind === 'drag') await mouse('mouseMoved', { button, buttons: 1 });
      else if (kind === 'down') await mouse('mousePressed', { button, buttons: button === 'right' ? 2 : 1, clickCount: count });
      else if (kind === 'up') await mouse('mouseReleased', { button, clickCount: count });
      else if (kind === 'wheel') await mouse('mouseWheel', { deltaX: dx, deltaY: dy });
      else {
        // The agent may have typed elsewhere since, so the cursor goes back to where the person left it.
        const at = caret ? await inPage(tabId, 'caret', ['back']).catch(() => []) : [];
        // They clicked away from every field: the browser would still put the letters in the one the agent is using.
        const nowhere = at.find((f) => f.frameId === 0)?.result?.nowhere && !at.some((f) => f.frameId !== 0 && f.result && !f.result.nowhere && f.result.held);
        if (kind === 'text') { if (!nowhere) await cdp(tabId, 'Input.insertText', { text }); }
        else if (kind === 'key') {
          const at = parseKey(key);
          if (at) { const sent = pressKey(tabId, at); sent.catch(() => undefined); await orBox(sent); }
        }
      }
      if (kind !== 'move' && kind !== 'wheel' && kind !== 'drag' && !asking.has(tabId)) await inPage(tabId, 'caret', ['keep']).catch(() => undefined);
      return { ok: true };
    });
  },
  /**
   * "Point at the preview": a picker drawn over one shared tab. The page keeps its clicks; each pick comes to Codoptic as its
   * own event with a picture. Only a tab in the Codoptic group can be pointed at (mine refuses the rest).
   */
  async point({ tabId, on = true }) {
    const tab = await mine(tabId);
    if (!on) return stopPointing(tabId, 'asked');
    if ([...pointing.keys()].some((id) => id !== tabId)) throw fail('busy', 'Codoptic is already pointing at another tab. Finish that one first.');
    pointing.set(tabId, { windowId: tab.windowId, frames: [] });
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['redact.js', 'pointCollect.js', 'pointer.js'] });
    } catch {
      pointing.delete(tabId);
      throw fail('failed', 'This page does not let Codoptic point at it. Try a page with a web address.');
    }
    const entry = pointing.get(tabId);
    if (entry) entry.frames = await sameSiteFrames(tabId, tab.url).catch(() => []);
    return { ok: true, url: brief(tab).url };
  },
  /** Brings the tab to the front of the person's browser. */
  async reveal({ tabId }) {
    const tab = await mine(tabId);
    await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return { ok: true };
  },
  /** A tab of its own for testing a page, handed over to Codoptic's test runner. */
  async relay({ tabId, off }) {
    if (off) { relayed.delete(tabId); return { ok: true }; }
    await mine(tabId);
    await attach(tabId);
    relayed.add(tabId);
    return cdp(tabId, 'Target.getTargetInfo');
  },
  async cdp({ tabId, sessionId, method, params }) {
    if (!relayed.has(tabId)) throw fail('noTab', 'That tab is not being tested.');
    if (REFUSED.test(method)) throw fail('refused', `${method} is not allowed in the person's browser.`);
    return chrome.debugger.sendCommand(sessionId ? { tabId, sessionId } : { tabId }, method, params);
  },
  async shot({ tabId }) {
    const tab = await mine(tabId);
    await attach(tabId);
    // This picture goes to a model, so what is typed in private fields is covered while it is taken.
    await inPage(tabId, 'veil', [true]);
    try {
      const { data } = await cdp(tabId, 'Page.captureScreenshot', { format: 'jpeg', quality: 70 });
      return { ...brief(tab), data, mimeType: 'image/jpeg' };
    } finally {
      await inPage(tabId, 'veil', [false]).catch(() => undefined);
    }
  },
  /** Where the tab is after an action, and any box the page put up. */
  async after({ tabId }) {
    // Some pages never say they have finished. What they show is read either way.
    const tab = await loaded(tabId, 4_000).catch(() => null);
    const dialog = dialogs.get(tabId);
    dialogs.delete(tabId);
    answers.delete(tabId);
    const chooser = choosers.delete(tabId);
    // A window takes a moment to appear after the page asked for it.
    for (let i = 0; i < 20 && expected.has(tabId); i += 1) await new Promise((r) => setTimeout(r, 100));
    expected.delete(tabId);
    const opened = [];
    for (const id of openedBy.get(tabId) ?? []) { const made = await loaded(id, 5_000).catch(() => null); if (made) opened.push(brief(made)); }
    openedBy.delete(tabId);
    let files = downloads.get(tabId);
    for (let i = 0; i < 20 && files?.some((file) => file.state === 'started'); i += 1) await new Promise((r) => setTimeout(r, 150));
    downloads.delete(tabId);
    return { ...(tab ? brief(tab) : { closed: true }), dialog, chooser, downloads: files, opened };
  },
  async close({ tabId }) {
    if (!(await ours()).some((t) => t.id === tabId)) throw fail('noTab', 'That tab is not in the Codoptic group.');
    dialogs.delete(tabId);
    // A page with unsaved work asks first. It is told to stay, and the browser then never says whether the tab closed.
    const left = (async () => {
      for (let i = 0; i < 25; i += 1) {
        await new Promise((r) => setTimeout(r, 120));
        if (dialogs.has(tabId)) break;
      }
      return 'left';
    })();
    if ((await Promise.race([chrome.tabs.remove(tabId).catch(() => 'closed'), left])) === 'left' && await chrome.tabs.get(tabId).catch(() => null)) {
      dialogs.delete(tabId);
      throw fail('unsaved', 'That page has unsaved work, so its tab was left open for the person.');
    }
    attached.delete(tabId);
    return { ok: true };
  },
  /** "Show Tic how": starts or stops recording the one tab. Only steps the redaction rules allow leave the browser. */
  async record({ tabId, on }) {
    if (!on) { await stopRecording(tabId, 'asked'); return { ok: true }; }
    if (recording.size) throw fail('busy', 'Codoptic is already recording a tab. Stop that one first.');
    const tab = await mine(tabId);
    const address = rules.pageAddress(tab.url || tab.pendingUrl);
    const timer = setTimeout(() => void stopRecording(tabId, 'timeout'), RECORD_MS);
    recording.set(tabId, { address, timer });
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['redact.js', 'recorder.js'] });
    } catch {
      clearTimeout(timer);
      recording.delete(tabId);
      throw fail('failed', 'This page does not let Codoptic watch it. Try a page with a web address.');
    }
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#8a1c1c' }).catch(() => undefined);
    await chrome.action.setBadgeText({ tabId, text: 'REC' }).catch(() => undefined);
    if (address) sendStep(tabId, { kind: 'page', address });
    return { ok: true, address: address ?? '', untilMs: RECORD_MS };
  },
  /** The run is over: hand every tab back, so the browser's bar goes away. */
  async rest() { for (const id of [...attached]) await release(id); return { ok: true }; },
  async reload() { setTimeout(() => chrome.runtime.reload(), 200); return { ok: true }; },
  async ping() { return { ok: true, paused: await paused() }; },
};

/**
 * The frames of the tab that are on the same site as the page: only they get the picker. Found by asking every frame its origin,
 * so a frame from another site never has our script put into it. Returns their frame ids.
 */
async function sameSiteFrames(tabId, pageUrl) {
  const origin = new URL(pageUrl).origin;
  const probes = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => location.origin }).catch(() => []);
  const ids = probes.filter((probe) => probe.frameId !== 0 && probe.result === origin).map((probe) => probe.frameId);
  if (ids.length) await chrome.scripting.executeScript({ target: { tabId, frameIds: ids }, files: ['redact.js', 'pointCollect.js', 'pointer.js'] }).catch(() => undefined);
  return ids;
}

/** The frame steps a pick came through, checked: at most ten, each a finite place. */
function stepsOf(raw) {
  return (Array.isArray(raw?.frames) ? raw.frames : []).slice(0, 10).filter((s) => s && Number.isFinite(s.left) && Number.isFinite(s.top));
}

/** A pick, checked again here, with its picture taken from the visible tab, then sent on. The end of pointing is passed on too. */
async function pointed(tabId, raw) {
  if (raw?.kind === 'ended') return stopPointing(tabId, 'ended');
  if (raw?.kind === 'notice') return void port?.postMessage({ event: 'pointNotice', tabId, why: String(raw.why ?? '') });
  const pick = self.CodopticPoint.cleanPick(raw);
  if (!pick) return;
  if (await paused()) return void stopPointing(tabId, 'paused');
  const { windowId } = pointing.get(tabId) ?? {};
  // A pick from a frame is in that frame's own page: moved into the top window, where the picture is taken.
  const steps = stepsOf(raw);
  if (steps.length) {
    pick.box = self.CodopticPicture.toTopBox(pick.box, steps);
    pick.blanks = pick.blanks.map((b) => self.CodopticPicture.toTopBox(b, steps));
  }
  const picture = await pictureOf(tabId, windowId, pick).catch(() => null);
  const { vw: _vw, vh: _vh, dpr: _dpr, blanks: _blanks, ...kept } = pick;
  port?.postMessage({ event: 'point', tabId, pick: { ...kept, picture } });
}

/**
 * The picked area of the tab, as a JPEG with private fields blanked. The browser only shows the tab it is showing, so a tab
 * in the background has no picture: null, and the pick goes without one. The picker is hidden while the picture is taken.
 */
async function pictureOf(tabId, windowId, pick) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active || windowId === undefined || !pick.vw || !pick.vh) return null;
  const view = { width: pick.vw, height: pick.vh };
  const region = self.CodopticPicture.pictureRegion(pick.box, view);
  if (!region.width || !region.height) return null;
  const frames = pointing.get(tabId)?.frames ?? [];
  const overlay = (show) => chrome.scripting.executeScript({ target: { tabId, frameIds: [0, ...frames] }, func: (on) => (on ? globalThis.__codopticPointer?.showOverlay() : globalThis.__codopticPointer?.hideOverlay()), args: [show] }).catch(() => undefined);
  await overlay(false);
  let shown;
  try { shown = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 80 }); }
  finally { await overlay(true); }
  const bitmap = await createImageBitmap(await (await fetch(shown)).blob());
  // Each axis has its own scale: the capture is the visible page at the device pixel ratio, so a picture is cut where the element is.
  const cut = self.CodopticPicture.cutIn(region, view, { width: bitmap.width, height: bitmap.height });
  const k = Math.min(1, 900 / Math.max(cut.w, cut.h, 1));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(cut.w * k)), Math.max(1, Math.round(cut.h * k)));
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, cut.x, cut.y, cut.w, cut.h, 0, 0, canvas.width, canvas.height);
  context.fillStyle = '#1f2937';
  for (const b of self.CodopticPicture.blankRegions(pick.blanks, region, cut.sx * k, cut.sy * k)) context.fillRect(b.x, b.y, b.width, b.height);
  bitmap.close?.();
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
  if (blob.size > PICK_PICTURE_MAX) return null;
  return { mediaType: 'image/jpeg', data: base64(new Uint8Array(await blob.arrayBuffer())) };
}
function base64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Stops the picker in a tab, if it is pointing, and tells Codoptic why. */
async function stopPointing(tabId, why) {
  const entry = pointing.get(tabId);
  if (!entry) return { ok: true };
  pointing.delete(tabId);
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [0, ...(entry.frames ?? [])] }, func: () => globalThis.__codopticPointer?.stop() }).catch(() => undefined);
  port?.postMessage({ event: 'pointStopped', tabId, why });
  return { ok: true };
}

/** One step to Codoptic, after the rules have checked it here as well. */
function sendStep(tabId, raw) {
  const step = rules.cleanStep(raw);
  if (step) port?.postMessage({ event: 'rec', tabId, step });
}

/** Ends a recording: the page's mark and listeners go, the badge clears, and Codoptic is told why. */
async function stopRecording(tabId, why) {
  const was = recording.get(tabId);
  if (!was) return;
  clearTimeout(was.timer);
  recording.delete(tabId);
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: () => globalThis.__codopticRecorderStop?.() }).catch(() => undefined);
  await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => undefined);
  port?.postMessage({ event: 'recStopped', tabId, why });
}

async function run(method, params) {
  if (!Object.hasOwn(methods, method)) throw fail('unknown', 'This extension is older than Codoptic. Update it in Settings.');
  const ending = ['ping', 'rest', 'reload'].includes(method) || ((method === 'cast' || method === 'record') && !params.on) || (method === 'point' && !params.on);
  if (!ending && (await paused())) throw fail('paused', 'The person paused Codoptic in this browser. Do not try again until they resume it.');
  return methods[method](params);
}

async function setPaused(on) {
  await chrome.storage.local.set({ paused: on });
  if (on) for (const id of [...recording.keys()]) await stopRecording(id, 'paused');
  if (on) for (const id of [...pointing.keys()]) await stopPointing(id, 'paused');
  if (on) for (const id of [...attached]) await release(id);
  badge();
  port?.postMessage({ event: 'paused', paused: on });
}

// Only this extension's own pop-up can send these: no page is allowed to message it.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  // A recorded click, choice or field change from the page's own top frame. Nothing else from a page is taken.
  // A pick or the end of pointing, from the picker in the page's top frame of a tab being pointed at. Nothing else is taken.
  if (message && message.codopticPoint !== undefined) {
    const tabId = sender.tab?.id;
    const frames = pointing.get(tabId)?.frames ?? [];
    if (tabId !== undefined && (sender.frameId === 0 || frames.includes(sender.frameId)) && pointing.has(tabId)) void pointed(tabId, message.codopticPoint);
    return false;
  }
  if (message && message.codopticRecord !== undefined) {
    const tabId = sender.tab?.id;
    if (tabId !== undefined && sender.frameId === 0 && recording.has(tabId)) sendStep(tabId, message.codopticRecord);
    return false;
  }
  // Only the extension's own menu may ask, never a script running in a page.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  (async () => {
    if (message.do === 'stopRecording') for (const id of [...recording.keys()]) await stopRecording(id, 'asked');
    if (message.do === 'pause') await setPaused(true);
    if (message.do === 'resume') await setPaused(false);
    if (message.do === 'share') {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab && /^https?:/.test(tab.url ?? '')) await join(tab);
    }
    if (message.do === 'unshare') {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) { await release(tab.id); await chrome.tabs.ungroup(tab.id); }
    }
    connect();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const list = await ours();
    reply({ status, why, paused: await paused(), tabs: list.length, shareable: /^https?:/.test(tab?.url ?? ''), shared: list.some((t) => t.id === tab?.id), recording: [...recording.keys()] });
  })();
  return true;
});
chrome.tabs.onRemoved.addListener((id) => {
  if (recording.has(id)) void stopRecording(id, 'closed');
  for (const of of [attached, dialogs, casting, logs, queues]) of.delete(id);
  if (relayed.delete(id)) port?.postMessage({ event: 'cdpGone', tabId: id });
});
// Taken out of the group by the person: it is theirs again, so it is neither shown nor tested from here on.
chrome.tabs.onUpdated.addListener(async (id, changed) => {
  if (changed.groupId === undefined || !attached.has(id) || (await ours()).some((tab) => tab.id === id)) return;
  if (relayed.has(id)) port?.postMessage({ event: 'cdpGone', tabId: id });
  await release(id);
});
// A recorded tab that loads another page: its listeners went with the old page, so they go back in and the new address is kept.
// Also catches pages that change address without a full load (pushState): the address is sent, once per change.
chrome.tabs.onUpdated.addListener(async (id, changed, tab) => {
  const was = recording.get(id);
  if (!was || (changed.status !== 'complete' && changed.url === undefined)) return;
  const address = rules.pageAddress(tab.url);
  // A full load lost the page's listeners, so they go back in; a change of address alone keeps them.
  if (changed.status === 'complete') await chrome.scripting.executeScript({ target: { tabId: id, frameIds: [0] }, files: ['redact.js', 'recorder.js'] }).catch(() => undefined);
  if (address && address !== was.address && recording.has(id)) {
    was.address = address;
    sendStep(id, { kind: 'page', address });
  }
});
// Leaving the page (a new address, or a reload) ends pointing: the picker does not follow the person to the next page.
chrome.tabs.onUpdated.addListener((id, changed) => {
  if (changed.status === 'loading' && pointing.has(id)) void stopPointing(id, 'left');
});
chrome.alarms.create('connect', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();
badge();
