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
  await chrome.scripting.executeScript({ target, files: ['page.js'] });
  return chrome.scripting.executeScript({ target, func: (n, a) => globalThis.__codopticPage(n, ...a), args: [name, args] });
}
/** "e5" is in the page itself; "f12e5" is in frame 12. */
function split(ref) {
  const m = /^(?:f(\d+))?(e\d+)$/.exec(ref ?? '');
  if (!m) throw fail('badRef', 'Use a reference from the last read, such as e5.');
  return { frameId: Number(m[1] ?? 0), ref: m[2] };
}

async function attach(tabId) {
  if (attached.has(tabId)) return;
  await chrome.debugger.attach({ tabId }, '1.3').catch((error) => { throw fail('busy', `The browser would not hand over that tab: ${error.message}. Developer tools or another extension may be using it.`); });
  attached.add(tabId);
  await cdp(tabId, 'Page.enable');
  // The tab stays in the background; the page is told it has focus so that menus and fields behave.
  await cdp(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true });
}
const cdp = (tabId, method, params) => {
  let timer;
  return Promise.race([
    chrome.debugger.sendCommand({ tabId }, method, params),
    new Promise((_, no) => { timer = setTimeout(() => no(fail('timeout', `The browser did not answer (${method}).`)), 10_000); }),
  ]).finally(() => clearTimeout(timer));
};
async function release(tabId) {
  if (!attached.delete(tabId)) return;
  await chrome.debugger.detach({ tabId }).catch(() => undefined);
}
chrome.debugger.onDetach.addListener(async ({ tabId }, reason) => {
  attached.delete(tabId);
  // Cancel on the browser's own bar means stop, not "try again".
  if (reason === 'canceled_by_user') await setPaused(true);
});
chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
  if (method !== 'Page.javascriptDialogOpening') return;
  // Leaving a page with unsaved work is the person's decision too.
  const accept = params.type === 'alert';
  dialogs.set(tabId, `${params.type}: ${String(params.message).slice(0, 300)}${accept ? '' : ' (answered Cancel)'}`);
  // "Are you sure?" is a decision for the person, so it is answered no and reported.
  chrome.debugger.sendCommand({ tabId }, 'Page.handleJavaScriptDialog', { accept }).catch(() => undefined);
});

const KEYS = { Enter: [13, '\r'], Tab: [9], Escape: [27], Backspace: [8], Delete: [46], ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39], Home: [36], End: [35], PageUp: [33], PageDown: [34], Space: [32, ' '] };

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
  async pointer({ tabId, ref, x, y, submits, leads }) {
    await mine(tabId);
    await attach(tabId);
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    // A page sees the pointer arrive and can put something else there, so it is looked at again right before the press.
    const now = await methods.page({ tabId, name: 'locate', ref });
    if (now.error) return { error: now.error };
    if (now.covered) return { error: 'covered' };
    if ((submits !== undefined && now.submits !== submits) || (leads !== undefined && now.leads !== leads)) return { error: 'changed' };
    const at = { x: now.x, y: now.y, button: 'left', clickCount: 1 };
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
    return { ok: true };
  },
  async text({ tabId, text, ref }) {
    await mine(tabId);
    await attach(tabId);
    // The page may have moved the cursor since the field was selected.
    const ready = ref === undefined ? {} : await methods.page({ tabId, name: 'holds', ref });
    if (ready.error) return { error: ready.error };
    await cdp(tabId, 'Input.insertText', { text });
    return { ok: true };
  },
  async key({ tabId, key }) {
    if (!KEYS[key]) throw fail('badKey', `Keys: ${Object.keys(KEYS).join(', ')}.`);
    await mine(tabId);
    await attach(tabId);
    const [code, text] = KEYS[key];
    const base = { key: key === 'Space' ? ' ' : key, code: key, windowsVirtualKeyCode: code };
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) });
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    return { ok: true };
  },
  async shot({ tabId }) {
    const tab = await mine(tabId);
    await attach(tabId);
    const { data } = await cdp(tabId, 'Page.captureScreenshot', { format: 'jpeg', quality: 70 });
    return { ...brief(tab), data, mimeType: 'image/jpeg' };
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
  if ((await paused()) && !['ping', 'rest', 'reload'].includes(method)) throw fail('paused', 'The person paused Codoptic in this browser. Do not try again until they resume it.');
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
chrome.tabs.onRemoved.addListener((id) => { attached.delete(id); dialogs.delete(id); });
chrome.alarms.create('connect', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();
badge();
