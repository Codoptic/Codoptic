/**
 * Carries out what Codoptic on this computer asks, only in tabs of the "Codoptic" group. It talks to one program,
 * the local Codoptic helper the browser starts for this extension alone; web pages and other extensions cannot reach it.
 */
const HOST = 'com.codoptic.bridge';
const GROUP = 'Codoptic';
const MAX_TABS = 12;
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
/** One thing at a time in a tab, so the person's click and the agent's never mix into each other. */
const queues = new Map();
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
  return (await chrome.tabs.query({})).filter((tab) => groups.has(tab.groupId));
}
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
  if (method !== 'Page.javascriptDialogOpening') return;
  // Leaving a page with unsaved work is the person's decision too.
  const accept = params.type === 'alert';
  dialogs.set(tabId, `${params.type}: ${String(params.message).slice(0, 300)}${accept ? '' : ' (answered Cancel)'}`);
  // "Are you sure?" is a decision for the person, so it is answered no and reported.
  chrome.debugger.sendCommand({ tabId }, 'Page.handleJavaScriptDialog', { accept }).catch(() => undefined);
});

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
    if (name === 'read' || name === 'focused') {
      const frames = await inPage(tabId, name, args);
      return frames.filter((f) => f.result).sort((a, b) => a.frameId - b.frameId).map((f) => ({ frameId: f.frameId, ...f.result }));
    }
    const at = ref === undefined ? { frameId: 0 } : split(ref);
    const [frame] = await inPage(tabId, name, ref === undefined ? args : [at.ref, ...args], at.frameId);
    if (!frame?.result) throw fail('failed', 'The page did not answer.');
    return frame.result;
  },
  async pointer({ tabId, ref, x, y, submits, leads, button = 'left', count = 1, hover = false }) {
    await mine(tabId);
    await attach(tabId);
    return inTurn(tabId, async () => {
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    // A page sees the pointer arrive and can put something else there, so it is looked at again right before the press.
    const now = await methods.page({ tabId, name: 'locate', ref });
    if (now.error) return { error: now.error };
    if (now.covered) return { error: 'covered' };
    if ((submits !== undefined && now.submits !== submits) || (leads !== undefined && now.leads !== leads)) return { error: 'changed' };
    if (hover) return { ok: true };
    for (let clickCount = 1; clickCount <= count; clickCount += 1) {
      const at = { x: now.x, y: now.y, button, clickCount };
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
    }
    return { ok: true };
    });
  },
  /** From one control to another, in steps, as a hand moves it. */
  async drag({ tabId, from, to }) {
    await mine(tabId);
    await attach(tabId);
    return inTurn(tabId, async () => {
      const end = await methods.page({ tabId, name: 'locate', ref: to });
      const start = await methods.page({ tabId, name: 'locate', ref: from });
      // Bringing the first into view can move the second, so it is measured again without scrolling.
      const now = await methods.page({ tabId, name: 'where', ref: to });
      for (const at of [start, end, now]) if (at.error) return { error: at.error };
      if (start.covered) return { error: 'covered' };
      if (!now.inView) return { error: 'apart' };
      const move = (x, y, buttons) => cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: buttons ? 'left' : 'none', buttons });
      await move(start.x, start.y, 0);
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x, y: start.y, button: 'left', buttons: 1, clickCount: 1 });
      try {
        for (let i = 1; i <= 12; i += 1) await move(start.x + ((now.x - start.x) * i) / 12, start.y + ((now.y - start.y) * i) / 12, 1);
      } finally {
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
  async key({ tabId, key }) {
    const at = parseKey(key);
    if (!at) throw fail('badKey', `Keys: ${Object.keys(KEYS).join(', ')}, a letter or digit, with cmd, ctrl, alt or shift in front, such as cmd+a.`);
    // The clipboard is the person's: copying from it would show the agent what they last copied.
    if (at.modifiers & 6 && /^[cvx]$/i.test(at.key)) throw fail('badKey', 'Copy, cut and paste use the person\'s own clipboard. Read the text and type it instead.');
    await mine(tabId);
    await attach(tabId);
    return inTurn(tabId, async () => { await pressKey(tabId, at); return { ok: true }; });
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
  async person({ tabId, kind, x, y, dx, dy, button = 'left', count = 1, text, key, held = 0, caret }) {
    await mine(tabId);
    await attach(tabId);
    return inTurn(tabId, async () => {
      const mouse = (type, more) => cdp(tabId, 'Input.dispatchMouseEvent', { type, x, y, modifiers: held, ...more });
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
          if (at) await pressKey(tabId, at);
        }
      }
      if (kind !== 'move' && kind !== 'wheel' && kind !== 'drag') await inPage(tabId, 'caret', ['keep']).catch(() => undefined);
      return { ok: true };
    });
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
    const tab = await loaded(tabId, 10_000).catch(() => null);
    const dialog = dialogs.get(tabId);
    dialogs.delete(tabId);
    return { ...(tab ? brief(tab) : { closed: true }), dialog };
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
  /** The run is over: hand every tab back, so the browser's bar goes away. */
  async rest() { for (const id of [...attached]) await release(id); return { ok: true }; },
  async reload() { setTimeout(() => chrome.runtime.reload(), 200); return { ok: true }; },
  async ping() { return { ok: true, paused: await paused() }; },
};

async function run(method, params) {
  if (!Object.hasOwn(methods, method)) throw fail('unknown', 'This extension is older than Codoptic. Update it in Settings.');
  const ending = ['ping', 'rest', 'reload'].includes(method) || (method === 'cast' && !params.on);
  if (!ending && (await paused())) throw fail('paused', 'The person paused Codoptic in this browser. Do not try again until they resume it.');
  return methods[method](params);
}

async function setPaused(on) {
  await chrome.storage.local.set({ paused: on });
  if (on) for (const id of [...attached]) await release(id);
  badge();
  port?.postMessage({ event: 'paused', paused: on });
}

// Only this extension's own pop-up can send these: no page is allowed to message it.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  // Only the extension's own menu may ask, never a script running in a page.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  (async () => {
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
    reply({ status, why, paused: await paused(), tabs: list.length, shareable: /^https?:/.test(tab?.url ?? ''), shared: list.some((t) => t.id === tab?.id) });
  })();
  return true;
});
chrome.tabs.onRemoved.addListener((id) => {
  for (const of of [attached, dialogs, casting, logs, queues]) of.delete(id);
  if (relayed.delete(id)) port?.postMessage({ event: 'cdpGone', tabId: id });
});
// Taken out of the group by the person: it is theirs again, so it is neither shown nor tested from here on.
chrome.tabs.onUpdated.addListener(async (id, changed) => {
  if (changed.groupId === undefined || !attached.has(id) || (await ours()).some((tab) => tab.id === id)) return;
  if (relayed.has(id)) port?.postMessage({ event: 'cdpGone', tabId: id });
  await release(id);
});
chrome.alarms.create('connect', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();
badge();
