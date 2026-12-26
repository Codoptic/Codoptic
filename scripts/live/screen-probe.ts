/**
 * The live view with the real extension in a real browser and a throwaway profile: streaming a tab in the background, the
 * person taking over, both at once, the fuller set of actions, signing in, and page tests through the relay.
 * Usage: tsx scripts/live/screen-probe.ts [chrome|edge|brave]. Nothing of the person's own is touched; the Keychain is a stand-in.
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const which = (process.argv[2] ?? 'chrome') as 'chrome' | 'edge' | 'brave';
const dir = mkdtempSync(path.join(os.tmpdir(), 'csp-'));
process.env.CODOPTIC_STATE_DIR = path.join(dir, 's');
process.env.CODOPTIC_BROWSER_SUPPORT_DIR = path.join(dir, 'support');
const PASSWORD = `probe-${Math.random().toString(36).slice(2)}`;

const PAGES: Record<string, string> = {
  '/moving': `<title>Moving</title><h1 id=n>0</h1><script>let i=0;setInterval(()=>n.textContent=++i,50)</script>`,
  '/desk': `<title>Desk</title><style>body{margin:0;font:16px sans-serif}#s{height:3000px}</style><input id=a aria-label=First style="position:absolute;left:20px;top:20px;width:200px;height:30px"><input id=b aria-label=Second style="position:absolute;left:20px;top:80px;width:200px;height:30px"><button id=p style="position:absolute;left:300px;top:20px;width:100px;height:40px" onclick="o.textContent+=' press:'+event.isTrusted">Press</button><button ondblclick="o.textContent+=' double:'+event.isTrusted" style="position:absolute;left:300px;top:80px">Twice</button><button oncontextmenu="event.preventDefault();o.textContent+=' right:'+event.isTrusted" style="position:absolute;left:300px;top:130px">Menu</button><button onmouseenter="o.textContent+=' hover'" style="position:absolute;left:300px;top:180px">Point</button><button id=d1 style="position:absolute;left:20px;top:240px">Card</button><button id=d2 style="position:absolute;left:300px;top:240px">Box</button><label style="position:absolute;left:20px;top:300px">Photo <input type=file onchange="this.files[0].text().then(t=>o.textContent+=' file:'+this.files[0].name+':'+t.length)"></label><p id=o style="position:absolute;left:20px;top:350px"></p><div id=s></div><script>let down=0;d1.onmousedown=()=>down=1;d2.onmouseup=()=>{if(down)o.textContent+=' dropped'}</script>`,
  '/hang': `<title>Hang</title><button>Stuck</button><script>setTimeout(()=>{const t=Date.now();while(Date.now()-t<13000);},600)</script>`,
  '/login': `<title>Log in</title><form onsubmit="event.preventDefault();document.body.textContent=(u.value==='mia'&&w.value==='${PASSWORD}')?'Welcome Mia':'Wrong'"><label>User <input id=u></label><label>Password <input id=w type=password></label><button>Log in</button></form>`,
  '/two': `<title>Two steps</title><form id=f onsubmit="event.preventDefault();if(!document.getElementById('w')){f.innerHTML='<label>Password <input id=w type=password></label><button>Sign in</button>'}else document.body.textContent=w.value==='${PASSWORD}'?'Inside':'Wrong'"><label>Email <input id=u type=email></label><button>Next</button></form>`,
  '/wide': `<title>Wide</title><p id=w></p><script>const say=()=>w.textContent='width '+innerWidth;say();onresize=say;console.log('hello from the page');setTimeout(()=>{throw new Error('boom')},50)</script>`,
  '/ask': `<title>Ask</title><button style="position:absolute;left:20px;top:20px;width:120px;height:40px" onclick="o.textContent+=confirm('Delete 7?')?' yes':' no'">Delete</button><button onclick="o.textContent+=confirm('Pay $900?')?' paid':' kept'" style="position:absolute;left:200px;top:20px">Later</button><p id=o style="position:absolute;top:80px"></p>`,
  // The address only looks like a provider's: enough for the extension to take it for a check, with nobody else's site involved.
  '/checked': `<title>Checked</title><div id=w style="width:320px">Verify you<iframe src="/hcaptcha.com/box" width=300 height=80></iframe></div>`,
  '/hcaptcha.com/box': `<body onclick="parent.document.title='PRESSED'"><button>I am human</button>`,
  '/victim': `<title>Victim</title><button onclick="top.postMessage('right','*')">Agree</button>`,
  '/forger': `<title>Forger</title><body onclick="parent.postMessage('stolen','*')" style="background:#fdd"><script>onmessage=e=>e.data.codopticFrame&&parent.postMessage(e.data,'*')</script>`,
  '/honest': `<title>Honest</title><p>Terms</p><iframe id=t src="OTHER/victim" width=300 height=120></iframe><p id=o></p><script>onmessage=e=>{if(typeof e.data==='string')o.textContent+=e.data}</script>`,
  // The page around keeps the frame's call to itself and lets its own frame call instead.
  '/forged': `<title>Forged</title><script>addEventListener('message',e=>{if(typeof e.data==='string')return void(o.textContent+=e.data);if(e.source===t.contentWindow){e.stopImmediatePropagation();p.contentWindow.postMessage(e.data,'*')}},true)</script><iframe id=t src="OTHER/victim" width=300 height=120></iframe><iframe id=p src="/forger" width=300 height=120></iframe><p id=o></p>`,
  '/card': `<title>Card</title><input name=cardnumber value=4111111111111111 style="font:40px monospace;width:700px">`,
};

async function main() {
  const { startBridge, stopBridge, linkStatus } = await import('@/lib/browser-bridge/bridge');
  const { connectBrowser } = await import('@/lib/browser-bridge/install');
  const { CHROMIUM, extensionFolder, hostManifestPath } = await import('@/lib/browser-bridge/paths');
  const { userBrowser } = await import('@/lib/code-space/runtime/tools/userBrowserTool');
  const { BrowserController } = await import('@/lib/code-space/runtime/browserController');
  const hub = await import('@/lib/live-view/hub');
  const logins = await import('@/lib/browser-bridge/logins');
  const kept = new Map<string, string>();
  logins.keychain.run = async (args, input) => {
    const id = args[args.indexOf('-a') + 1]!;
    if (args[0] === '-i') { const m = / -a (\S+) -w (\S+)/.exec(input!)!; kept.set(m[1]!, m[2]!); return ''; }
    if (args[0] === 'find-generic-password') return `${kept.get(id)}\n`;
    kept.delete(id);
    return '';
  };
  const site = http.createServer((req, res) => {
    const page = PAGES[req.url ?? ''];
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html' });
    const other = `http://localhost:${(site.address() as AddressInfo).port}`;
    res.end(`<!doctype html><meta charset=utf-8>${page?.replaceAll('OTHER', other) ?? '<title>Other</title>Other page'}`);
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  await startBridge();
  connectBrowser(which);
  const profile = path.join(dir, 'profile');
  const home = path.join(dir, 'home');
  for (const at of [path.join(profile, 'NativeMessagingHosts'), path.join(home, 'Library/Application Support', CHROMIUM[which].support, 'NativeMessagingHosts')]) {
    mkdirSync(at, { recursive: true });
    cpSync(hostManifestPath(which), path.join(at, path.basename(hostManifestPath(which))));
  }
  const child = spawn(`/Applications/${CHROMIUM[which].app}.app/Contents/MacOS/${CHROMIUM[which].app}`, [`--user-data-dir=${profile}`, '--headless=new', '--no-first-run', '--use-mock-keychain', '--no-default-browser-check', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], env: { ...process.env, CFFIXED_USER_HOME: home } });
  let failed = 0;
  /** Runs something in the extension itself, over the browser's own debugging pipe. */
  let asked = 100;
  const ask = (method: string, params: object, sessionId?: string) => new Promise<Record<string, unknown>>((resolve) => {
    const id = (asked += 1);
    let text = '';
    const out = child.stdio[4] as NodeJS.ReadableStream;
    const hear = (chunk: Buffer) => {
      text += String(chunk);
      for (const part of text.split('\0').slice(0, -1)) { const got = JSON.parse(part) as { id?: number; result?: Record<string, unknown> }; if (got.id === id) { out.off('data', hear); resolve(got.result ?? {}); } }
    };
    out.on('data', hear);
    (child.stdio[3] as NodeJS.WritableStream).write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
  });
  const inWorker = async (expression: string) => {
    const { targetInfos } = await ask('Target.getTargets', {}) as { targetInfos: Array<{ targetId: string; type: string; url: string }> };
    const worker = targetInfos.find((target) => target.type === 'service_worker' && target.url.endsWith('/background.js'))!;
    const { sessionId } = await ask('Target.attachToTarget', { targetId: worker.targetId, flatten: true }) as { sessionId: string };
    await ask('Runtime.evaluate', { expression, awaitPromise: true }, sessionId);
  };
  const check = (name: string, ok: boolean, detail: unknown = '') => {
    if (!ok) failed += 1;
    console.log(`${which} ${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     ${String(detail).replaceAll('\n', '\n     ').slice(0, 700)}`}`);
  };
  const giveUp = setTimeout(() => { console.log(`${which} FAIL gave up after 110 s`); child.kill(); process.exit(1); }, 110_000);
  try {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    (child.stdio[3] as NodeJS.WritableStream).write(`${JSON.stringify({ id: 1, method: 'Extensions.loadUnpacked', params: { path: extensionFolder() } })}\0`);
    for (let i = 0; i < 60 && !linkStatus(which).connected; i += 1) await new Promise((resolve) => setTimeout(resolve, 250));
    check('connects', linkStatus(which).connected);
    if (!linkStatus(which).connected) return;
    const runId = 'probe';
    const host = { decide: () => ({ permission: 'auto' }), parkApproval: async () => null };
    const events: string[] = [];
    const ctx = { root: dir, runId, autonomy: 'full_access_local', artifacts: new Map(), emitRuntime: async (type: string, payload: unknown) => { events.push(type + JSON.stringify(payload)); }, imageInput: true };
    const use = async (input: Record<string, unknown>) => {
      const out = await userBrowser(host as never, { id: 'c', name: 'user_browser', input: { browser: which, ...input } } as never, ctx as never);
      events.push(out.content);
      return out.content;
    };
    const ref = (text: string, name: string) => new RegExp(`\\[(\\w+)\\] [\\w ]+ "${name}`).exec(text)?.[1] ?? `no-${name}`;
    let frames = 0;
    let first = 0;
    let size = 0;
    let doing: { words: string; x?: number } | null = null;
    let last = '';
    let began = Date.now();
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const look = () => hub.watchScreen(runId, (m) => {
      if (m.type === 'frame') { frames += 1; first ||= Date.now() - began; size = Math.max(size, m.frame.data.length); last = m.frame.data; }
      if (m.type === 'state' && m.state.doing?.x !== undefined) doing = m.state.doing;
    });

    let page = await use({ action: 'open', url: `${base}/moving` });
    const tab = Number(/Tab (\d+)/.exec(page)?.[1]);
    began = Date.now();
    const stopLooking = look();
    await sleep(3_000);
    check(`streams a tab in the background (${(frames / 3).toFixed(1)} a second, first after ${first} ms, up to ${Math.round(size / 1024)} KB)`, frames >= 15 && first < 1_500, `${frames} pictures, first ${first}`);
    stopLooking();
    await sleep(400);
    frames = 0;
    await sleep(800);
    check('sends nothing while nobody watches', frames === 0, frames);
    look();

    const go = async (where: string) => (page = await use({ action: 'open', tab, url: base + where }));
    const act = (input: Record<string, unknown>) => use({ tab, ...input });
    await go('/desk');
    check('takes over only when asked', (await hub.personInput(runId, { kind: 'text', text: 'x' }))?.includes('Take over') === true);
    hub.setMode(runId, 'person');
    let done = false;
    const waiting = act({ action: 'click', ref: ref(page, 'Press') }).then((out) => { done = true; return out; });
    const press = async (x: number, y: number) => { for (const kind of ['down', 'up'] as const) await hub.personInput(runId, { kind, x, y }); };
    await press(100, 35);
    await hub.personInput(runId, { kind: 'text', text: 'private words' });
    await hub.personInput(runId, { kind: 'key', key: 'cmd+a' });
    await hub.personInput(runId, { kind: 'text', text: 'mine' });
    await press(350, 40);
    await hub.personInput(runId, { kind: 'wheel', x: 200, y: 300, dx: 0, dy: 50 });
    await sleep(300);
    check('the agent waits while the person has it', !done && hub.screenState(runId).waiting);
    hub.setMode(runId, 'agent');
    let out = await waiting;
    check('hands back: the agent goes on and hears only that the page was used', done && out.includes('The person used the browser') && !out.includes('private words'), out);
    out = await act({ action: 'read' });
    check('the person typed and clicked for real, and select-all worked', out.includes('"First" = "mine"') && (out.match(/press:true/g)?.length ?? 0) === 2, out);
    check('says it once', !out.includes('The person used'), out);
    check('shows where the agent points', Boolean(doing && (doing as { x?: number }).x !== undefined), JSON.stringify(doing));

    await go('/desk');
    hub.setMode(runId, 'together');
    await press(100, 35);
    const both = act({ action: 'type', ref: ref(page, 'Second'), text: 'agent words here' });
    for (const letter of 'person') { await hub.personInput(runId, { kind: 'text', text: letter }); await sleep(120); }
    await both;
    for (const letter of 'person') await hub.personInput(runId, { kind: 'text', text: letter });
    out = await act({ action: 'read' });
    check('both type at once, each in their own field', out.includes('"First" = "personperson"') && out.includes('"Second" = "agent words here"'), out);

    // Clicked away from every field: the person's letters may not land in the one the agent is using.
    await go('/desk');
    await press(700, 550);
    await sleep(1_400);
    await act({ action: 'type', ref: ref(page, 'Second'), text: 'agent' });
    await hub.personInput(runId, { kind: 'text', text: 'STRAY' });
    out = await act({ action: 'read' });
    check('letters typed after clicking away go nowhere', out.includes('"Second" = "agent"') && !out.includes('STRAY'), out);
    hub.setMode(runId, 'agent');

    // A page from another site runs in another process; the pictures must follow.
    await act({ action: 'open', url: `${base.replace('127.0.0.1', 'localhost')}/moving` });
    const came: number[] = [];
    for (let i = 0; i < 8; i += 1) { frames = 0; await sleep(300); came.push(frames); }
    check('still streams on another site', came.slice(-4).reduce((sum, many) => sum + many, 0) >= 6, came.join(' '));
    if (process.env.PROBE_VERBOSE) console.log(`${which} pictures per 300 ms after changing site: ${came.join(' ')}`);

    const { extensionDriver: linkOf } = await import('@/lib/browser-bridge/bridge');
    const link = linkOf(which)!;
    const fresh = await link.call<{ tabId: number }>('open', { url: `${base}/desk` });
    const together = await Promise.allSettled([link.call('cast', { tabId: fresh.tabId, on: true }), link.call('key', { tabId: fresh.tabId, key: 'Tab' }), link.call('shot', { tabId: fresh.tabId })]);
    check('a fresh tab can be shown and used at once', together.every((one) => one.status === 'fulfilled'), JSON.stringify(together));
    await link.call('cast', { tabId: fresh.tabId, on: false });
    if (which === 'chrome') {
      await link.call('open', { tabId: fresh.tabId, url: `${base}/hang` });
      await sleep(900);
      const stuck = link.call('pointer', { tabId: fresh.tabId, ref: 'e1', x: 1, y: 1 }).then(() => 'went', (error: Error) => error.message);
      const answer = await stuck;
      await sleep(4_000);
      check('a page that hangs is reported and does not hold up its tab for good', /not respond|not answer/.test(answer) && await link.call('key', { tabId: fresh.tabId, key: 'Tab' }).then(() => true, () => false), answer);
    }
    // The person drags the tab out of the group while it is on show: from then on it is theirs again.
    if (which === 'chrome') await link.call('open', { tabId: fresh.tabId, url: `${base}/moving` });
    let seen = 0;
    const off = link.onTab!(fresh.tabId, (message) => { if (message.event === 'frame') seen += 1; });
    await link.call('open', { tabId: fresh.tabId, url: `${base}/moving` });
    await link.call('cast', { tabId: fresh.tabId, on: true });
    await sleep(500);
    const before = seen;
    await inWorker(`chrome.tabs.ungroup(${fresh.tabId})`);
    await sleep(400);
    seen = 0;
    await sleep(500);
    check('a tab taken out of the group is no longer shown', before > 0 && seen === 0, `${before} before, ${seen} after`);
    off();

    await go('/desk');
    await act({ action: 'double_click', ref: ref(page, 'Twice') });
    await act({ action: 'right_click', ref: ref(page, 'Menu') });
    await act({ action: 'hover', ref: ref(page, 'Point') });
    await act({ action: 'drag', ref: ref(page, 'Card'), to: ref(page, 'Box') });
    writeFileSync(path.join(dir, 'big.txt'), 'x'.repeat(1_500_000));
    writeFileSync(path.join(dir, '.env'), 'KEY=1');
    const given = await act({ action: 'upload', ref: ref(page, 'Photo'), path: 'big.txt' });
    await sleep(300);
    out = await act({ action: 'read' });
    check('double click, right click, hover, drag', ['double:true', 'right:true', 'hover', 'dropped'].every((word) => out.includes(word)), out);
    check('gives a project file of 1.5 MB', out.includes('file:big.txt:1500000'), `${given}\n${out}`);
    out = await act({ action: 'upload', ref: ref(page, 'Photo'), path: '.env' });
    check('never gives a file with keys', out.includes('can hold keys'), out);
    out = await act({ action: 'upload', ref: ref(page, 'Photo'), path: '../../../etc/hosts' });
    check('nor one outside the project', out.includes('not a file in this project'), out);

    await go('/ask');
    out = await act({ action: 'click', ref: ref(page, 'Delete') });
    check('a question of the page gets No, and the agent hears its words', out.includes('Delete 7?') && out.includes('accept: true'), out);
    out = await act({ action: 'click', ref: ref(page, 'Delete'), accept: true });
    check('and Yes when told to', out.includes(' yes'), out);
    const askTab = (await import('@/lib/browser-bridge/bridge')).extensionDriver(which)!;
    await askTab.call('pointer', { tabId: tab, ref: ref(page, 'Later'), x: 1, y: 1, accept: { text: '', only: 'Delete 7?' } });
    await askTab.call('after', { tabId: tab });
    out = await act({ action: 'read' });
    check('a yes to one question is no yes to another', out.includes('kept') && !out.includes('paid'), out);
    hub.setMode(runId, 'person');
    for (const [answer, words] of [[true, 'yes yes'], [false, 'yes yes no']] as const) {
      const began = Date.now();
      let took = 0;
      const pressed = press(60, 40).then(() => { took = Date.now() - began; });
      let box;
      for (let i = 0; i < 30 && !(box = hub.screenState(runId).box); i += 1) await sleep(100);
      await hub.personInput(runId, { kind: 'answer', ok: answer });
      await pressed;
      check('and their click does not wait for the answer', took < 3_000, `${took} ms`);
      await sleep(300);
      const text = (await link.call<Array<{ lines: string[] }>>('page', { tabId: tab, name: 'read' }))[0]!.lines.join(' ');
      check(`the person answers what their own click brought up (${answer ? 'OK' : 'Cancel'})`, box?.message === 'Delete 7?' && text.replace(/.*kept/, 'yes').length >= 3 && text.includes(answer ? 'kept yes' : 'kept yes no'), `${JSON.stringify(box)} ${text} (${words})`);
    }
    hub.setMode(runId, 'agent');
    await go('/checked');
    out = await act({ action: 'click', ref: 'text=Verify you', x: 50, y: 70 });
    const title = (await askTab.call<{ title: string }>('after', { tabId: tab })).title;
    check('no click reaches a check through what surrounds it', out.includes('check for a person') && title === 'Checked', `${title} ${out}`);
    await go('/honest');
    out = await act({ action: 'click', ref: ref(page, 'Agree') });
    check("a control in another site's frame gets a real click", (await act({ action: 'read' })).includes('right'), out);
    await go('/forged');
    out = await act({ action: 'click', ref: ref(page, 'Agree') });
    page = await act({ action: 'read' });
    check('a page cannot move that click to somewhere else', !page.includes('stolen') && /moved|Read the page again|in front/.test(out), `${out}\n${page}`);

    await go('/wide');
    await act({ action: 'console' });
    out = await act({ action: 'size', width: 375, height: 700 });
    check('shows the page at phone size', out.includes('width 375'), out);
    await act({ action: 'size' });
    await go('/wide');
    await sleep(200);
    out = await act({ action: 'console' });
    check('reads the console and uncaught errors', out.includes('hello from the page') && out.includes('boom'), out);
    out = await act({ action: 'back' });
    check('goes back', out.includes('Tab '), out);

    await go('/login');
    out = await act({ action: 'sign_in' });
    check('without a saved sign-in, it hands over to the person', out.includes('hand_over'), out);
    await logins.addLogin(base, 'mia', PASSWORD);
    await go('/login');
    out = await act({ action: 'sign_in' });
    check('signs in with a saved one', out.includes('Welcome Mia'), out);
    await logins.addLogin(base, 'mia@example.com', PASSWORD);
    await go('/two');
    out = await act({ action: 'sign_in' });
    check('says so when the form is still there', out.includes('still there'), out);
    await go('/two');
    out = await act({ action: 'sign_in', text: 'mia@example.com' });
    check('signs in over two steps, as the user named', out.includes('Inside'), out);
    const other = (base.replace('127.0.0.1', 'localhost'));
    check('never offers it to another address', logins.loginsFor(other).length === 0);
    check('the password is in no result or event', !events.join('\n').includes(PASSWORD));

    await go('/card');
    const { extensionDriver } = await import('@/lib/browser-bridge/bridge');
    const shown = last;
    const shot = await extensionDriver(which)!.call<{ data: string }>('shot', { tabId: tab });
    check('takes a picture for the model', shot.data.length > 1_000 && shown.length > 0);

    const tests = new BrowserController();
    const opened = await tests.open({ root: dir, runId, url: `${base}/wide`, viewport: { width: 375, height: 700 }, capture: false });
    const onShow = hub.screenState(runId).sources.find((source) => source.kind === 'tests');
    check('page tests run in the connected browser', onShow?.where === CHROMIUM[which].name, JSON.stringify(onShow));
    check('at the size asked for, with its errors', (await tests.view(opened.sessionId))?.includes('width 375') === true && tests.diagnostics(opened.sessionId)!.pageErrors.includes('boom'), JSON.stringify(tests.diagnostics(opened.sessionId)));
    await tests.act(opened.sessionId, { do: 'open', path: '/desk' });
    await tests.act(opened.sessionId, { do: 'click', role: 'button', name: 'Press' });
    await tests.act(opened.sessionId, { do: 'type', role: 'textbox', name: 'First', text: 'tested' });
    check('clicks and types there', (await tests.view(opened.sessionId))?.includes('press:true') === true, await tests.view(opened.sessionId));
    check('takes its picture', (await tests.picture(opened.sessionId))!.length > 1_000);
    const driver = extensionDriver(which)!;
    const testTab = Number(onShow?.id.split(':')[1]);
    for (const method of ['Storage.getCookies', 'Network.getAllCookies', 'Browser.close', 'Target.createTarget', 'DOM.setFileInputFiles'])
      check(`refuses ${method}`, await driver.call('cdp', { tabId: testTab, method, params: {} }).then(() => false, (error: { code: string }) => error.code === 'refused'));
    check('refuses a tab that is not under test', await driver.call('cdp', { tabId: tab, method: 'Runtime.evaluate', params: { expression: '1' } }).then(() => false, () => true));
    await tests.close(opened.sessionId);
    check('closes the test tab behind it', !(await driver.call<Array<{ tabId: number }>>('tabs')).some((item) => item.tabId === testTab));
    const clean = await tests.open({ root: dir, runId, url: `${base}/moving`, capture: false, clean: true });
    frames = 0;
    await sleep(1_200);
    check(`the separate browser streams too (${frames} in 1.2 s)`, frames >= 5, frames);
    await tests.close(clean.sessionId);
    hub.screenEnded(runId);
    check('nothing is left when the run ends', hub.screenState(runId).sources.length === 0);
  } catch (error) {
    check('ran to the end', false, (error as Error).stack);
  } finally {
    clearTimeout(giveUp);
    child.kill();
    await stopBridge();
    site.close();
    site.closeAllConnections();
    await new Promise((resolve) => setTimeout(resolve, 500));
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    console.log(`${which}: ${failed ? `${failed} failed` : 'all passed'}`);
    process.exit(failed ? 1 : 0);
  }
}
void main();
