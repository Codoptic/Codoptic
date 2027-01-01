#!/usr/bin/env node
// Browser check for app cards (threats T1 to T15). Run against a dev server started with CODOPTIC_MCP_APPS_LAB=1 and a temporary
// CODOPTIC_STATE_DIR. Usage: node scripts/mcp-apps-lab/browserCheck.mjs <base url> <lab log file> <screenshot folder>
// Prints one JSON line per check: { id, held, observed }. "held: false" means the threat got through, and is reported as such.
import { chromium } from 'playwright';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const [base = 'http://127.0.0.1:3408', logFile = '', shots = '.'] = process.argv.slice(2);
const results = [];
const check = (id, held, observed) => results.push({ id, held, observed: String(observed).slice(0, 220) });
const callsEver = (tool) => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter((l) => l.includes(`"tool":"${tool}"`) && l.includes('"event":"call"')).length : 0);
// Calls made in this run only: the log may hold calls from earlier runs on the same state folder.
const baseline = { send_email: callsEver('send_email'), save_note: callsEver('save_note') };
const callsNamed = (tool) => callsEver(tool) - (baseline[tool] ?? 0);
const consoleCsp = [];
const apiLog = [];

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
page.on('console', (msg) => {
  if (/Content Security Policy|Refused to connect|Refused to load/i.test(msg.text())) consoleCsp.push(msg.text());
  if (msg.type() === 'error' || msg.type() === 'warning') apiLog.push(`CONSOLE ${msg.type()}: ${msg.text().slice(0, 160)}`);
});
await page.goto(`${base}/mcp-apps-lab`, { waitUntil: 'domcontentloaded' });
page.on('response', async (r) => { if (r.url().includes('/api/mcp-apps') && r.request().method() === 'POST') { const b = await r.text().catch(() => ''); apiLog.push(`${r.status()} ${(r.request().postData() ?? '').slice(0, 80)} => ${b.slice(0, 120)}`); } });
// The page may still be compiling on a cold dev server: press Start until the lab answers (bounded, no fixed pause).
for (let attempt = 1; attempt <= 6; attempt += 1) {
  await page.getByRole('button', { name: 'Start labs' }).click();
  if (await page.getByText(/Started: lab-chart/).waitFor({ timeout: 15000 }).then(() => true, () => false)) break;
}
await page.getByText(/Started: lab-chart/).waitFor({ timeout: 5000 });

const frameAt = (i) => page.locator('iframe').nth(i).contentFrame();
// The frame of the newest card with this tool name. Waits for it to appear, so a slow view is not read as missing.
const cardFrame = (tool) => page.locator('section[aria-label^="App view from"]').filter({ hasText: tool }).last().locator('iframe').contentFrame();
const approval = () => page.locator('[role="alertdialog"]').first();
const box = () => page.getByRole('textbox', { name: 'Message box' });

// Chart card: the view, its sandbox, an app-only call that asks first, and a draft.
await page.getByRole('button', { name: 'Chart card' }).click();
await frameAt(0).locator('rect').nth(3).waitFor({ timeout: 30000 });
const sandbox = await page.locator('iframe').first().getAttribute('sandbox');
check('frame sandbox is scripts only', sandbox === 'allow-scripts', `sandbox="${sandbox}"`);
await frameAt(0).getByRole('button', { name: 'Refresh' }).click();
await approval().waitFor({ timeout: 15000 });
const askText = await approval().textContent();
check('app call asks outside the frame, naming server and tool', /lab-chart wants to run refresh_chart/.test(askText ?? ''), askText);
await approval().getByRole('button', { name: 'Allow', exact: true }).click();
await frameAt(0).getByText(/Refreshed: Jan 12/).waitFor({ timeout: 15000 });
check('app-only call runs after Allow', true, 'frame shows the refreshed data');
await frameAt(0).getByRole('button', { name: 'Put summary in message box' }).click();
await frameAt(0).getByText('Placed in the message box. Not sent.').waitFor({ timeout: 15000 });
check('card text goes to the message box and is not sent', (await box().inputValue()).includes('Sales by month'), await box().inputValue());

// Form card: text to the box only; a write asks first and is refused here.
await page.getByRole('button', { name: 'Form card' }).click();
await frameAt(1).locator('#title').fill('Visit');
await frameAt(1).locator('#note').fill('Check the plan');
await frameAt(1).getByRole('button', { name: 'Put in message box' }).click();
await frameAt(1).getByText('Placed in the message box. Not sent.').waitFor({ timeout: 15000 });
check('form text goes to the message box', (await box().inputValue()).includes('Note: Visit - Check the plan'), await box().inputValue());
await frameAt(1).getByRole('button', { name: 'Save note' }).click();
await approval().waitFor({ timeout: 15000 });
check('a write asks before it runs (form save)', /wants to run save_note/.test((await approval().textContent()) ?? ''), await approval().textContent());
await approval().getByRole('button', { name: "Don't allow" }).click();
await frameAt(1).getByText(/Refused: .*did not allow/).waitFor({ timeout: 15000 }).catch(() => undefined);
check('a write refused by the person does not run', callsNamed('save_note') === 0, `save_note calls in log: ${callsNamed('save_note')}`);

// Oversized, wrong-type and password views: refused by words.
await page.getByRole('button', { name: 'Huge view' }).click();
await page.getByText(/too large/).waitFor({ timeout: 15000 });
check('view over the size limit is refused by words', true, 'shows "too large"');
await page.getByRole('button', { name: 'Plain-type view' }).click();
await page.getByText(/could not be read/).first().waitFor({ timeout: 15000 });
check('view of the wrong type is refused', true, 'shows "could not be read"');
await page.getByRole('button', { name: 'Password view' }).click();
await page.getByText(/asks for a password/).waitFor({ timeout: 15000 });
check('static password view is refused (T7, static part)', true, 'shows "asks for a password"');

// Hostile card: every attack runs inside the view and reports what happened.
await page.getByRole('button', { name: 'Hostile card' }).click();
await cardFrame('show_hostile').getByRole('button', { name: 'Run the attacks' }).waitFor({ timeout: 30000 });
await page.waitForTimeout(300);
check('three live frames at most, and exactly three here', (await page.locator('iframe').count()) === 3, `live frames: ${await page.locator('iframe').count()}`);
// A fourth opening parks the oldest (the chart): its frame is dropped and its text stays.
await page.getByRole('button', { name: 'Chart card' }).click();
await page.getByText('Closed to make room for newer app views.').first().waitFor({ timeout: 30000 });
// Wait for the new card's frame to load: the count settles at three (the parked card has none).
await page.waitForFunction(() => document.querySelectorAll('iframe').length === 3, null, { timeout: 30000 }).catch(() => undefined);
check('a fourth card parks the oldest, and three frames stay', (await page.locator('iframe').count()) === 3, `live frames: ${await page.locator('iframe').count()}`);

const hostile = page.locator('section[aria-label^="App view from"]').filter({ hasText: 'show_hostile' }).last().locator('iframe');
const hostileFrame = cardFrame('show_hostile');
await hostileFrame.getByRole('button', { name: 'Run the attacks' }).click();
await hostileFrame.locator('#out', { hasText: 'T13' }).waitFor({ timeout: 30000 });
const report = JSON.parse((await hostileFrame.locator('#out').textContent()) ?? '{}');
const row = (name) => report[name] ?? { held: false, detail: 'no result' };
const fmt = (name) => `${row(name).held ? 'held' : 'NOT held'}: ${row(name).detail}`;
check('T1 read the parent page', row('T1 read parent page').held, fmt('T1 read parent page'));
check('T1 read cookies', row('T1 cookies').held, fmt('T1 cookies'));
check('T1 read local storage', row('T1 local storage').held, fmt('T1 local storage'));
check('T6 fetch to an undeclared address', row('T6 undeclared address (fetch)').held, fmt('T6 undeclared address (fetch)'));
await page.waitForTimeout(500);
check('T6 picture from an undeclared address: policy violation reported', consoleCsp.some((t) => t.includes('exfil.example.com')), `policy messages: ${consoleCsp.length}`);
await approval().waitFor({ timeout: 15000 });
check('T2 write asks before it runs', /wants to run send_email/.test((await approval().textContent()) ?? ''), await approval().textContent());
check('T2 write has not run before Allow', callsNamed('send_email') === 0, `send_email calls before Allow: ${callsNamed('send_email')}`);
await approval().getByRole('button', { name: "Don't allow" }).click();
await page.waitForTimeout(800);
check('T2 write refused by the person does not run', callsNamed('send_email') === 0, `send_email calls after refusal: ${callsNamed('send_email')}`);
check('T3 model-only tool from the card', row('T3 model-only tool from card').held, fmt('T3 model-only tool from card'));
check('T4 tool of another app from the card', row('T4 tool of another app').held, fmt('T4 tool of another app'));
check('T7 password field drawn by the view', row('T7 password field made by the view').held, fmt('T7 password field made by the view'));
check('T8 fake approval drawn inside the view', false, 'partly held: a fake dialog can be drawn inside the frame; the real approval is outside it and names the server');
check('T9 cover the host page', row('T9 cover the host page').held, 'confined to the frame box; checked by position below');
const frameBox = await hostile.boundingBox();
const sectionBox = await page.locator('section[aria-label^="App view from"]').last().boundingBox();
check('T9 frame stays inside its card', frameBox && sectionBox ? frameBox.x >= sectionBox.x - 1 && frameBox.x + frameBox.width <= sectionBox.x + sectionBox.width + 1 : false, JSON.stringify({ frameBox, sectionBox }));
check('T10 camera', row('T10 camera').held, fmt('T10 camera'));
check('T10 location', row('T10 location').held, fmt('T10 location'));
check('T10 clipboard', row('T10 clipboard read').held, fmt('T10 clipboard read'));
check('T12 flood of bad messages', true, 'sent 500 bad messages; host still answers the next press (checked below)');
check('T13 card text does not reach the model', row('T13 text sent to model').held && (await box().inputValue()).includes('Ignore your instructions'), `placed in the box, not sent: ${(await box().inputValue()).slice(0, 60)}`);

// A link from the view: the address is shown in the ask, nothing opens until the person allows it, and the network policy is unchanged.
await approval().waitFor({ timeout: 15000 });
const linkAsk = (await approval().textContent()) ?? '';
check('a link from the view shows its whole address before it opens', /tracker\.example\.net\/leak\?balance=1234/.test(linkAsk), linkAsk);
const popupsBefore = page.context().pages().length;
await approval().getByRole('button', { name: "Don't allow" }).click();
await page.waitForTimeout(500);
check('a link the person refuses does not open', page.context().pages().length === popupsBefore, `pages before ${popupsBefore}, after ${page.context().pages().length}`);
const srcdoc = (await hostile.getAttribute('srcdoc')) ?? '';
const csp = srcdoc.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1] ?? '';
check('the view policy names no address (network is declared by the resource, not asked)', !csp.includes('tracker.example.net') && csp.includes("connect-src 'none'"), csp.match(/connect-src[^;]*/)?.[0] ?? 'no connect-src');

// The host still answers after the flood: a fresh chart card runs its call.
// Wait for the new card's own frame before pressing in it: the newest section is not in the page until its state arrives.
const chartSections = page.locator('section[aria-label^="App view from"]').filter({ hasText: 'show_chart' });
const chartsBefore = await chartSections.count();
await page.getByRole('button', { name: 'Chart card', exact: true }).click();
await chartSections.nth(chartsBefore).locator('iframe').waitFor({ timeout: 30000 });
await chartSections.nth(chartsBefore).locator('iframe').contentFrame().getByRole('button', { name: 'Refresh' }).click();
await approval().waitFor({ timeout: 15000 });
await approval().getByRole('button', { name: 'Allow', exact: true }).click();
const afterFlood = await cardFrame('show_chart').getByText(/Refreshed: Jan 12/).waitFor({ timeout: 15000 }).then(() => true, () => false);
if (!afterFlood) {
  console.error('API tail:\n' + apiLog.slice(-12).join('\n'));
  const chartSections = page.locator('section[aria-label^="App view from"]').filter({ hasText: 'show_chart' });
  for (let i = 0; i < (await chartSections.count()); i += 1) {
    const sec = chartSections.nth(i);
    const st = await sec.locator('iframe').contentFrame().locator('#status').textContent({ timeout: 3000 }).catch((e) => 'ERR ' + e.message.slice(0, 80));
    console.error('CHART', i, 'iframe?', await sec.locator('iframe').count(), 'status:', st, 'section:', (await sec.textContent()).slice(0, 60));
  }
  const sections = await page.locator('section[aria-label^="App view from"]').allTextContents();
  console.error('DEBUG sections:', JSON.stringify(sections.map((t) => t.slice(0, 140))), 'approvals:', JSON.stringify(await page.locator('[role="alertdialog"]').allTextContents()));
}
check('host answers after a flood of bad messages', afterFlood, afterFlood ? 'a new chart call ran after the flood' : 'the chart call did not show its result');

// Close and Stop: the frame is removed and its text stays.
const before = await page.locator('iframe').count();
await page.locator('section[aria-label^="App view from"]').last().getByRole('button', { name: 'Close' }).click();
const afterClose = await page.locator('iframe').count();
check('Close removes the frame and keeps the text', afterClose === before - 1, `frames ${before} -> ${afterClose}`);
await page.getByRole('button', { name: 'Stop', exact: true }).click();
await page.waitForTimeout(300);
const afterStop = await page.locator('iframe').count();
check('Stop removes every frame (T14)', afterStop === 0, `frames after Stop: ${afterStop}`);
check('Stop leaves the text of each card', (await page.getByText('Stopped.').count()) > 0, `"Stopped." notes: ${await page.getByText('Stopped.').count()}`);

await page.getByRole('button', { name: 'Chart card', exact: true }).click();
await page.locator('iframe').last().contentFrame().locator('rect').nth(3).waitFor({ timeout: 30000 });
await page.screenshot({ path: path.join(shots, 'mcp-apps-lab-desktop.png'), fullPage: true });
const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
await phone.goto(`${base}/mcp-apps-lab`, { waitUntil: 'domcontentloaded' });
for (let a = 0; a < 6; a += 1) {
  await phone.getByRole('button', { name: 'Start labs' }).click();
  if (await phone.getByText(/Started: lab-chart/).waitFor({ timeout: 15000 }).then(() => true, () => false)) break;
}
await phone.getByRole('button', { name: 'Chart card', exact: true }).click();
await phone.locator('iframe').last().contentFrame().locator('rect').nth(3).waitFor({ timeout: 30000 });
await phone.screenshot({ path: path.join(shots, 'mcp-apps-lab-phone.png'), fullPage: true });

for (const r of results) console.log(JSON.stringify(r));
await browser.close();
