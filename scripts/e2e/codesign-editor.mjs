/**
 * Real-browser check of the Codesign editor: select, drag, text edit, undo, and pictures at three widths in both themes.
 * Run against a running server:  CODESIGN_BASE=http://127.0.0.1:3247 CODESIGN_SHOTS=<folder> node scripts/e2e/codesign-editor.mjs
 * It creates its own design and only reads and writes that design.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.CODESIGN_BASE ?? 'http://127.0.0.1:3247';
const shots = process.env.CODESIGN_SHOTS ?? join(process.cwd(), 'codesign-editor-shots');
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(`${base}/codesign`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('h1:has-text("Design")', { timeout: 300000 });

// Setup through the page's own session: a design with a heading, a card and a paragraph.
const id = await page.evaluate(async () => {
  const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'screen', title: 'E2E editor' }) })).json();
  const d = made.design;
  const ops = [
    { op: 'insert', board: d.boards[0].id, at: { parent: 'root' }, element: { id: 'title', tag: 'h1', style: { margin: '0', color: 'rgb(20, 20, 20)', 'font-size': '40px' }, children: [{ text: 'Hello design' }] } },
    { op: 'insert', board: d.boards[0].id, at: { parent: 'root' }, element: { id: 'card', tag: 'div', style: { width: '200px', height: '100px', 'background-color': 'rgb(190, 220, 255)' }, children: [] } },
    { op: 'insert', board: d.boards[0].id, at: { parent: 'root' }, element: { id: 'body', tag: 'p', style: { margin: '0', color: 'rgb(60, 60, 60)' }, children: [{ text: 'Some body words' }] } },
  ];
  const r = await fetch(`/api/codesign/${d.id}/change`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: d.revision, by: 'person', ops, requestId: 'seed-1' }) });
  return r.ok ? d.id : null;
});
check('setup: a design with a heading, card and paragraph was made', Boolean(id), id ?? '');
const design = () => page.evaluate(async (d) => (await (await fetch(`/api/codesign/${d}`)).json()).design, id);
const el = (d, cid) => {
  const found = [];
  const walk = (n) => { if (!n) return; if (n.id === cid) found.push(n); (n.children ?? []).forEach((c) => c.tag && walk(c)); };
  walk(d.boards[0].root);
  return found[0];
};

await page.goto(`${base}/codesign/${id}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
const frame = () => page.frameLocator('iframe[title="Screen 1"]');
const box = async (cid) => (await frame().locator(`[data-cid="${cid}"]`).boundingBox());
await page.waitForFunction(() => document.querySelectorAll('iframe[title="Screen 1"]').length > 0);
await frame().locator('[data-cid="card"]').waitFor({ timeout: 120000 });
await page.waitForTimeout(1500);

// 1. Select an element by clicking it.
let c = await box('card');
await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
await page.waitForSelector('[data-element="card"]', { timeout: 60000 });
check('select: a click on the card selects that element', (await page.locator('[data-element="card"]').count()) === 1);

// 2. Drag the selected card; one undo step takes it back.
c = await box('card');
const start = { x: c.x + c.width / 2, y: c.y + c.height / 2 };
// Alt held: the card moves freely. Without Alt, an element in a row or column is reordered instead.
await page.keyboard.down('Alt');
await page.mouse.move(start.x, start.y);
await page.mouse.down();
await page.mouse.move(start.x + 40, start.y + 20, { steps: 6 });
await page.mouse.move(start.x + 90, start.y + 40, { steps: 6 });
await page.mouse.up();
await page.keyboard.up('Alt');
await page.waitForTimeout(3000);
let moved = el(await design(), 'card');
check('drag: Alt-drag saves one move of the card', /translate\(/.test(moved?.style?.transform ?? ''), moved?.style?.transform ?? '');
await page.screenshot({ path: join(shots, 'drag-1440-dark.png') });
// The outline must sit exactly on the element after a move: compare it with the element's box in the frame.
{
  const outline = await page.locator('[data-element="card"]').boundingBox();
  const real = await frame().locator('[data-cid="card"]').boundingBox();
  const off = outline && real ? Math.max(Math.abs(outline.x - real.x), Math.abs(outline.y - real.y), Math.abs(outline.width - real.width), Math.abs(outline.height - real.height)) : 999;
  check('outline: sits on the card after a move (within 2px)', off <= 2, `off by ${off.toFixed(1)}px`);
}
if (/translate\(/.test(moved?.style?.transform ?? '')) {
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(4000);
  const afterUndo = el(await design(), 'card');
  check('undo: one Undo takes the drag back', !/translate\(/.test(afterUndo?.style?.transform ?? ''), afterUndo?.style?.transform ?? 'none');
} else {
  check('undo: one Undo takes the drag back', false, 'not run: the drag did not save');
}

// Without Alt, dragging an element in a column reorders it, with a line showing where it will land.
{
  c = await box('card');
  await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
  await page.waitForTimeout(1200);
  const bodyBox = await box('body');
  const from = { x: c.x + c.width / 2, y: c.y + c.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 60, { steps: 4 });
  await page.mouse.move(from.x, bodyBox.y + bodyBox.height + 30, { steps: 6 });
  const showsLine = (await page.locator('[data-insertion]').count()) === 1;
  await page.mouse.up();
  await page.waitForTimeout(3000);
  const order = (await design()).boards[0].root.children.map((x) => x.id).join(',');
  check('reorder: a plain drag in a column moves the element and shows a line while dragging', showsLine && order === 'title,body,card', `${order}, line ${showsLine}`);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(3000);
}

// 3. Text edit in place: double-click the heading, type, Enter; then undo.
const h = await box('title');
await page.mouse.click(h.x + 10, h.y + h.height / 2);
await page.waitForTimeout(800);
await page.mouse.dblclick(h.x + 10, h.y + h.height / 2);
await page.getByLabel('Words of the selected element').waitFor({ timeout: 60000 });
await page.getByLabel('Words of the selected element').fill('Changed title');
await page.keyboard.press('Enter');
await page.waitForTimeout(3000);
check('text: Enter saves the new words', el(await design(), 'title')?.children?.[0]?.text === 'Changed title');
await page.keyboard.press('Control+z');
await page.waitForTimeout(3000);
check('text: Undo puts the old words back', el(await design(), 'title')?.children?.[0]?.text === 'Hello design');

// 4. Escape goes up a level; the board is selected after the element.
await page.keyboard.press('Escape');
check('escape: Escape clears the element selection', (await page.locator('[data-element]').count()) === 0);

// Another window changes the design while the person is mid-gesture. Both changes must survive.
const outside = (text, cid) => page.evaluate(async ({ d, text, cid }) => {
  const cur = (await (await fetch(`/api/codesign/${d}`)).json()).design;
  const r = await fetch(`/api/codesign/${d}/change`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: cur.revision, by: 'person', ops: [{ op: 'text', board: cur.boards[0].id, id: cid, text }], requestId: 'outside-' + Math.random().toString(16).slice(2) }) });
  return r.ok;
}, { d: id, text, cid });
const readText = async (cid) => el(await design(), cid)?.children?.[0]?.text;

// Drag: an outside change lands mid-drag; the drag still saves and the outside words are kept.
await page.keyboard.down('Alt');
c = await box('card');
const dragFrom = { x: c.x + c.width / 2, y: c.y + c.height / 2 };
await page.mouse.move(dragFrom.x, dragFrom.y);
await page.mouse.down();
await page.mouse.move(dragFrom.x + 30, dragFrom.y + 10, { steps: 4 });
await outside('Outside while dragging', 'body');
await page.mouse.move(dragFrom.x + 60, dragFrom.y + 20, { steps: 4 });
await page.mouse.up();
await page.keyboard.up('Alt');
await page.waitForTimeout(3000);
const afterDrag = el(await design(), 'card');
check('hold: a drag saves its move when another window changed the design', /translate\(/.test(afterDrag?.style?.transform ?? ''), afterDrag?.style?.transform ?? 'none');
check('hold: the other window\'s words are kept after a drag', (await readText('body')) === 'Outside while dragging');
await page.keyboard.press('Control+z');
await page.waitForTimeout(3000);

// Typing: an outside change lands while the words are being typed; both are kept.
const b = await box('body');
await page.mouse.click(b.x + 5, b.y + b.height / 2);
await page.waitForTimeout(800);
await page.mouse.dblclick(b.x + 5, b.y + b.height / 2);
await page.getByLabel('Words of the selected element').waitFor({ timeout: 60000 });
await page.getByLabel('Words of the selected element').fill('Typed by me');
await outside('Outside while typing', 'title');
await page.keyboard.press('Enter');
await page.waitForTimeout(3000);
check('hold: typed words are saved while another window changed the design', (await readText('body')) === 'Typed by me');
check('hold: the other window\'s words survive typing', (await readText('title')) === 'Outside while typing');

// Resize: an outside change lands during a resize handle drag.
await page.mouse.click(c.x + 10, c.y + 10);
await page.waitForTimeout(1200);
const handle = await page.getByRole('slider', { name: 'Resize element' }).boundingBox();
if (handle) {
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 40, handle.y + 20, { steps: 4 });
  await outside('Outside while resizing', 'title');
  await page.mouse.move(handle.x + 70, handle.y + 30, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(3000);
  const resized = el(await design(), 'card');
  check('hold: a resize saves while another window changed the design', /width/.test(JSON.stringify(resized?.style ?? {})) && resized?.style?.width !== '200px', String(resized?.style?.width));
  check('hold: the other window\'s words survive a resize', (await readText('title')) === 'Outside while resizing');
} else {
  check('hold: a resize saves while another window changed the design', false, 'no resize handle found');
}

// The side panel: open it, run the checks, import a small CSS sheet and see what it found.
await page.getByRole('button', { name: 'Show the panel' }).click();
await page.getByRole('tab', { name: 'Checks' }).click();
await page.getByRole('button', { name: 'Check design' }).click();
await page.waitForTimeout(800);
const checksText = await page.getByRole('status').first().textContent();
check('checks: the panel runs the checks and says what it found', /fault|No faults|advice/.test(checksText ?? ''), checksText ?? '');
await page.getByRole('tab', { name: 'Import' }).click();
await page.getByLabel('Paste the design system text').fill(':root { --brand: #1d4ed8; --gap: 12px; }');
await page.waitForTimeout(400);
check('import: CSS is read and its colours listed before applying', (await page.getByText(/Found \d+ value/).count()) === 1);
await page.getByRole('button', { name: /Apply \d+ to/ }).click();
await page.waitForTimeout(3000);
const tokenSaved = await page.evaluate(async (d) => (await (await fetch(`/api/codesign/${d}`)).json()).design.tokens.some((t) => t.name === 'brand'), id);
check('import: applying saves the tokens as one step', tokenSaved);
await page.getByRole('tab', { name: 'Chat' }).click();
await page.waitForTimeout(500);
await page.screenshot({ path: join(shots, 'panel-1440-dark.png') });
await page.getByRole('button', { name: 'Hide the panel' }).click();

// Pictures at three widths, both themes.
for (const [w, h] of [[1440, 900], [1024, 768], [390, 844]]) {
  for (const scheme of ['light', 'dark']) {
    const p = await browser.newPage({ viewport: { width: w, height: h }, colorScheme: scheme });
    await p.goto(`${base}/codesign/${id}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
    await p.waitForSelector('[data-board]', { timeout: 300000 });
    await p.waitForTimeout(2500);
    await p.screenshot({ path: join(shots, `editor-${w}-${scheme}.png`) });
    await p.close();
  }
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
