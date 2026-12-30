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
await page.keyboard.down('Meta');
await page.mouse.move(start.x, start.y);
await page.mouse.down();
await page.mouse.move(start.x + 40, start.y + 20, { steps: 6 });
await page.mouse.move(start.x + 90, start.y + 40, { steps: 6 });
await page.mouse.up();
await page.keyboard.up('Meta');
await page.waitForTimeout(3000);
let moved = el(await design(), 'card');
check('drag: Cmd-drag saves one move of the card', /translate\(/.test(moved?.style?.transform ?? ''), moved?.style?.transform ?? '');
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
await page.keyboard.down('Meta');
c = await box('card');
const dragFrom = { x: c.x + c.width / 2, y: c.y + c.height / 2 };
await page.mouse.move(dragFrom.x, dragFrom.y);
await page.mouse.down();
await page.mouse.move(dragFrom.x + 30, dragFrom.y + 10, { steps: 4 });
await outside('Outside while dragging', 'body');
await page.mouse.move(dragFrom.x + 60, dragFrom.y + 20, { steps: 4 });
await page.mouse.up();
await page.keyboard.up('Meta');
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
const handle = await page.getByRole('slider', { name: 'Resize element from the bottom right' }).boundingBox();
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
await page.getByRole('button', { name: 'More panels' }).click();
await page.getByRole('menuitem', { name: 'Checks' }).click();
await page.getByRole('button', { name: 'Check design' }).click();
await page.waitForTimeout(800);
const checksText = await page.getByRole('status').first().textContent();
check('checks: the panel runs the checks and says what it found', /fault|No faults|advice/.test(checksText ?? ''), checksText ?? '');
await page.getByRole('button', { name: 'More panels' }).click();
await page.getByRole('menuitem', { name: 'Import' }).click();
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

// Selection on a nested design: a wrapper holding a card that holds a line of words, and a footer beside it.
const nested = await page.evaluate(async () => {
  const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'screen', title: 'E2E selection' }) })).json();
  const d = made.design;
  const b = d.boards[0].id;
  const ins = (element, at = { parent: 'root' }) => ({ op: 'insert', board: b, at, element });
  const ops = [
    ins({ id: 'wrap', tag: 'div', style: { padding: '24px', width: '300px', 'background-color': 'rgb(235, 240, 250)' }, children: [] }),
    ins({ id: 'card', tag: 'div', style: { padding: '16px', 'background-color': 'rgb(190, 220, 255)' }, children: [] }, { parent: 'wrap' }),
    ins({ id: 'label', tag: 'p', style: { margin: '0', color: 'rgb(20, 20, 20)' }, children: [{ text: 'Inner words' }] }, { parent: 'card' }),
    ins({ id: 'footer', tag: 'div', style: { height: '60px', 'background-color': 'rgb(40, 40, 40)' }, children: [] }),
  ];
  const r = await fetch(`/api/codesign/${d.id}/change`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: d.revision, by: 'person', ops, requestId: 'sel-seed' }) });
  return r.ok ? d.id : null;
});
await page.goto(`${base}/codesign/${nested}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
const nframe = () => page.frameLocator('iframe[title="Screen 1"]');
const nbox = async (cid) => (await nframe().locator(`[data-cid="${cid}"]`).boundingBox());
const outlined = () => page.locator('[data-element]').evaluateAll((els) => els.map((e) => e.dataset.element).sort());
await nframe().locator('[data-cid="label"]').waitFor({ timeout: 120000 });
await page.waitForTimeout(1500);
{
  const lb = await nbox('label');
  const at = { x: lb.x + 5, y: lb.y + lb.height / 2 };
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(900);
  check('select: a click on words inside a card selects the outermost element', JSON.stringify(await outlined()) === '["wrap"]', JSON.stringify(await outlined()));
  await page.mouse.dblclick(at.x, at.y);
  await page.waitForTimeout(900);
  check('select: a double-click goes one level in, to the card', JSON.stringify(await outlined()) === '["card"]', JSON.stringify(await outlined()));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('select: Escape goes one level out, to the wrapper', JSON.stringify(await outlined()) === '["wrap"]', JSON.stringify(await outlined()));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('select: a second Escape leaves the elements and keeps the board', (await outlined()).length === 0);
  // The selection bar appears above the canvas when a board is chosen, so measure again before each press.
  const lb2 = await nbox('label');
  await page.keyboard.down('Meta');
  await page.mouse.click(lb2.x + 5, lb2.y + lb2.height / 2);
  await page.keyboard.up('Meta');
  await page.waitForTimeout(900);
  check('select: Cmd-click selects the deepest element under the pointer', JSON.stringify(await outlined()) === '["label"]', JSON.stringify(await outlined()));
  const fb = await nbox('footer');
  await page.keyboard.down('Shift');
  await page.mouse.click(fb.x + fb.width / 2, fb.y + fb.height / 2);
  await page.waitForTimeout(900);
  check('select: Shift-click adds an element to the selection', JSON.stringify(await outlined()) === '["footer","label"]', JSON.stringify(await outlined()));
  await page.mouse.click(fb.x + fb.width / 2, fb.y + fb.height / 2);
  await page.waitForTimeout(900);
  await page.keyboard.up('Shift');
  check('select: Shift-click on a selected element removes it', JSON.stringify(await outlined()) === '["label"]', JSON.stringify(await outlined()));
}
// Marquee from empty canvas: zoom out so there is canvas round the board, then drag from the bottom-right corner onto the footer.
await page.keyboard.press('-');
await page.keyboard.press('-');
await page.waitForTimeout(800);
{
  const canvas = await page.getByTestId('canvas').boundingBox();
  const fb = await nbox('footer');
  await page.mouse.move(canvas.x + canvas.width - 4, canvas.y + canvas.height - 4);
  await page.mouse.down();
  await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(900);
  check('marquee: a drag from empty canvas selects what it touches', JSON.stringify(await outlined()) === '["footer"]', JSON.stringify(await outlined()));
}
await page.keyboard.press('Meta+a');
await page.waitForTimeout(900);
check('select: Cmd+A selects everything on the board', JSON.stringify(await outlined()) === '["footer","wrap"]', JSON.stringify(await outlined()));
check('group: a multi-selection has one dashed outline round it', (await page.locator('[data-group-outline]').count()) === 1);
await page.screenshot({ path: join(shots, 'selection-1440-dark.png') });

// Resizing: a box, a circle and a row of two, on their own design. Sizes are read back from the saved design.
const sized = await page.evaluate(async () => {
  const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'screen', title: 'E2E resize' }) })).json();
  const d = made.design;
  const b = d.boards[0].id;
  const ins = (element, at = { parent: 'root' }) => ({ op: 'insert', board: b, at, element });
  const ops = [
    ins({ id: 'box', tag: 'div', style: { width: '120px', height: '60px', 'background-color': 'rgb(190, 220, 255)' }, children: [] }),
    ins({ id: 'circle', tag: 'div', style: { width: '100px', height: '100px', 'border-radius': '50%', 'background-color': 'rgb(255, 200, 200)' }, children: [] }),
    ins({ id: 'row', tag: 'div', style: { display: 'flex', 'flex-direction': 'row', gap: '12px' }, children: [] }),
    ins({ id: 'a', tag: 'div', style: { width: '80px', height: '40px', 'background-color': 'rgb(200, 255, 200)' }, children: [] }, { parent: 'row' }),
    ins({ id: 'b', tag: 'div', style: { width: '80px', height: '40px', 'background-color': 'rgb(255, 240, 180)' }, children: [] }, { parent: 'row' }),
    ins({ id: 'stage', tag: 'div', style: { display: 'block', width: '300px', height: '120px', position: 'relative' }, children: [] }),
    ins({ id: 'free', tag: 'div', style: { position: 'absolute', left: '20px', top: '20px', width: '80px', height: '40px', 'background-color': 'rgb(230, 200, 255)' }, children: [] }, { parent: 'stage' }),
  ];
  const r = await fetch(`/api/codesign/${d.id}/change`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: d.revision, by: 'person', ops, requestId: 'rsz-seed' }) });
  return r.ok ? d.id : null;
});
const readSized = () => page.evaluate(async (d) => (await (await fetch(`/api/codesign/${d}`)).json()).design, sized);
const sizeOf = (design, cid) => {
  const walk = (n) => { if (!n || !n.tag) return null; if (n.id === cid) return n; for (const c of n.children ?? []) { const f = walk(c); if (f) return f; } return null; };
  return walk(design.boards[0].root);
};
await page.goto(`${base}/codesign/${sized}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
const sframe = () => page.frameLocator('iframe[title="Screen 1"]');
const sbox = async (cid) => (await sframe().locator(`[data-cid="${cid}"]`).boundingBox());
const handleAt = (name) => page.getByRole('slider', { name: `Resize element from the ${name}` });
const zoomNow = async () => {
  const f = await page.locator('iframe[title="Screen 1"]').boundingBox();
  return f.width / (await readSized()).boards[0].w;
};
const dragHandle = async (name, dx, dy, keys = []) => {
  const h = await handleAt(name).boundingBox();
  for (const k of keys) await page.keyboard.down(k);
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + dx / 2, h.y + h.height / 2 + dy / 2, { steps: 3 });
  await page.mouse.move(h.x + h.width / 2 + dx, h.y + h.height / 2 + dy, { steps: 3 });
  await page.mouse.up();
  for (const k of keys.slice().reverse()) await page.keyboard.up(k);
  await page.waitForTimeout(2600);
};
await sframe().locator('[data-cid="box"]').waitFor({ timeout: 120000 });
await page.waitForTimeout(1200);
{
  const bx = await sbox('box');
  await page.mouse.click(bx.x + bx.width / 2, bx.y + bx.height / 2);
  await page.waitForTimeout(900);
  const cursors = await page.locator('[role="slider"][aria-label^="Resize element from the"]').evaluateAll((els) => Object.fromEntries(els.map((e) => [e.getAttribute('aria-label').replace('Resize element from the ', ''), getComputedStyle(e).cursor])));
  const want = { 'top left': 'nwse-resize', top: 'ns-resize', 'top right': 'nesw-resize', right: 'ew-resize', 'bottom right': 'nwse-resize', bottom: 'ns-resize', 'bottom left': 'nesw-resize', left: 'ew-resize' };
  check('handles: eight handles, each with the cursor for its direction', Object.keys(cursors).length === 8 && Object.entries(want).every(([k, v]) => cursors[k] === v), JSON.stringify(cursors));

  const z = await zoomNow();
  const w0 = sizeOf(await readSized(), 'box').style.width;
  await dragHandle('right', 40, 0);
  const w1 = parseFloat(sizeOf(await readSized(), 'box').style.width);
  check('resize: dragging the right handle widens the box by the drag', Math.abs(w1 - (parseFloat(w0) + 40 / z)) <= 2, `${w0} to ${w1}px at ${z.toFixed(2)}x`);

  // Shift at a corner keeps the proportion.
  const before = sizeOf(await readSized(), 'box').style;
  const wBefore = parseFloat(before.width), hBefore = parseFloat(before.height);
  await dragHandle('bottom right', 40, 0, ['Shift']);
  const after = sizeOf(await readSized(), 'box').style;
  const wAfter = parseFloat(after.width), hAfter = parseFloat(after.height);
  check('resize: Shift at a corner keeps the proportion', Math.abs(hAfter / wAfter - hBefore / wBefore) <= 0.03, `${wAfter}x${hAfter}`);

  // A circle keeps its proportion without Shift.
  const c = await sbox('circle');
  await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
  await page.waitForTimeout(900);
  const cw0 = parseFloat(sizeOf(await readSized(), 'circle').style.width);
  await dragHandle('right', 30, 0);
  const cs = sizeOf(await readSized(), 'circle').style;
  check('resize: a circle keeps its proportion by default', Math.abs(parseFloat(cs.width) - (cw0 + 30 / z)) <= 2 && Math.abs(parseFloat(cs.height) - parseFloat(cs.width)) <= 1.5, `${cs.width} x ${cs.height}`);

  // Option grows from the centre: the box's left edge moves left by the same amount it grows on the right.
  // The free element sits in a block, not a layout, so it can grow from its centre.
  const fr = await sbox('free');
  await page.keyboard.down('Meta');
  await page.mouse.click(fr.x + fr.width / 2, fr.y + fr.height / 2);
  await page.keyboard.up('Meta');
  await page.waitForTimeout(900);
  const bb = await sbox('free');
  const wb = parseFloat(sizeOf(await readSized(), 'free').style.width);
  await dragHandle('right', 20, 0, ['Alt']);
  const bbAfter = await sbox('free');
  const wa = parseFloat(sizeOf(await readSized(), 'free').style.width);
  check('resize: Option grows from the centre', Math.abs(wa - (wb + 40 / z)) <= 2 && bbAfter.x < bb.x - 10, `width ${wb} to ${wa}, left edge ${bb.x.toFixed(0)} to ${bbAfter.x.toFixed(0)}`);
  // Select the box again for the label and the minimum checks.
  const bxSel = await sbox('box');
  await page.mouse.click(bxSel.x + bxSel.width / 2, bxSel.y + bxSel.height / 2);
  await page.waitForTimeout(900);

  // A size label shows while the drag is held.
  const h = await handleAt('right').boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + 25, h.y + h.height / 2, { steps: 3 });
  const label = await page.locator('[data-size-label]').textContent().catch(() => null);
  await page.mouse.up();
  await page.waitForTimeout(2000);
  check('resize: a size label shows the width and height while resizing', Boolean(label && /×/.test(label)), label ?? 'none');

  // Never below four pixels.
  await page.mouse.click((await sbox('box')).x + 10, (await sbox('box')).y + 10);
  await page.waitForTimeout(900);
  await dragHandle('left', 900, 0);
  check('resize: the box never goes below four pixels', sizeOf(await readSized(), 'box').style.width === '4px', sizeOf(await readSized(), 'box').style.width);
}
// In a row, the element resizes and its neighbour keeps its place.
{
  await sframe().locator('[data-cid="a"]').waitFor({ timeout: 60000 });
  // A plain click picks the row (the outermost element), so Cmd-click picks the element itself.
  const aBox = await sbox('a');
  await page.keyboard.down('Meta');
  await page.mouse.click(aBox.x + aBox.width / 2, aBox.y + aBox.height / 2);
  await page.keyboard.up('Meta');
  await page.waitForTimeout(900);
  const bBefore = await sbox('b');
  const aw = parseFloat(sizeOf(await readSized(), 'a').style.width);
  const z = await zoomNow();
  await dragHandle('right', 30, 0);
  const bAfter = await sbox('b');
  const aStyle = sizeOf(await readSized(), 'a').style;
  const grew = (parseFloat(aStyle.width) - aw) * z;
  check('row: an element in a row resizes, the row flows round it and nothing moves out of place', Math.abs((bAfter.x - bBefore.x) - grew) <= 2 && !/translate/.test(aStyle.transform ?? '') && parseFloat(aStyle.width) > aw, `a ${aw} to ${aStyle.width}, b moved ${(bAfter.x - bBefore.x).toFixed(1)}px for ${grew.toFixed(1)}px of growth`);
}
// A selection resizes as one group: both elements grow with the group.
{
  const bx = await sbox('box');
  const cc = await sbox('circle');
  await page.mouse.click(bx.x + bx.width / 2, bx.y + bx.height / 2);
  await page.waitForTimeout(900);
  await page.keyboard.down('Shift');
  await page.mouse.click(cc.x + cc.width / 2, cc.y + cc.height / 2);
  await page.keyboard.up('Shift');
  await page.waitForTimeout(900);
  const boxW = parseFloat(sizeOf(await readSized(), 'box').style.width);
  const circW = parseFloat(sizeOf(await readSized(), 'circle').style.width);
  await dragHandle('right', 40, 0);
  const boxW2 = parseFloat(sizeOf(await readSized(), 'box').style.width);
  const circW2 = parseFloat(sizeOf(await readSized(), 'circle').style.width);
  check('resize: a selection resizes as one group', boxW2 > boxW && circW2 > circW, `box ${boxW} to ${boxW2}, circle ${circW} to ${circW2}`);
}
await page.screenshot({ path: join(shots, 'resize-1440-dark.png') });

// Moving: rows, a drop into another row, Option to copy, Cmd for free placement, and snapping to the board centre (Ctrl turns it off).
const moved2 = await page.evaluate(async () => {
  const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'screen', title: 'E2E move' }) })).json();
  const d = made.design;
  const b = d.boards[0].id;
  const ins = (element, at = { parent: 'root' }) => ({ op: 'insert', board: b, at, element });
  const ops = [
    ins({ id: 'rowA', tag: 'div', style: { display: 'flex', 'flex-direction': 'row', gap: '12px' }, children: [] }),
    ins({ id: 'a1', tag: 'div', style: { width: '60px', height: '40px', 'background-color': 'rgb(200, 255, 200)' }, children: [] }, { parent: 'rowA' }),
    ins({ id: 'a2', tag: 'div', style: { width: '60px', height: '40px', 'background-color': 'rgb(200, 220, 255)' }, children: [] }, { parent: 'rowA' }),
    ins({ id: 'rowB', tag: 'div', style: { display: 'flex', 'flex-direction': 'row', gap: '12px' }, children: [] }),
    ins({ id: 'b1', tag: 'div', style: { width: '60px', height: '40px', 'background-color': 'rgb(255, 230, 180)' }, children: [] }, { parent: 'rowB' }),
    ins({ id: 'snapper', tag: 'div', style: { width: '80px', height: '40px', 'background-color': 'rgb(240, 200, 240)' }, children: [] }),
  ];
  const r = await fetch(`/api/codesign/${d.id}/change`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: d.revision, by: 'person', ops, requestId: 'mv-seed' }) });
  return r.ok ? d.id : null;
});
const readMoved = () => page.evaluate(async (d) => (await (await fetch(`/api/codesign/${d}`)).json()).design, moved2);
const childIds = (design, cid) => {
  const walk = (n) => { if (!n || !n.tag) return null; if (n.id === cid) return n; for (const c of n.children ?? []) { const f = walk(c); if (f) return f; } return null; };
  return (walk(design.boards[0].root)?.children ?? []).filter((c) => c.tag).map((c) => c.id);
};
await page.goto(`${base}/codesign/${moved2}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
const mframe = () => page.frameLocator('iframe[title="Screen 1"]');
const mbox = async (cid) => (await mframe().locator(`[data-cid="${cid}"]`).boundingBox());
await mframe().locator('[data-cid="snapper"]').waitFor({ timeout: 120000 });
await page.waitForTimeout(1200);
{
  // Drop b1 (in the second row) into the first row, between a1 and a2. A double-click first takes b1, one level in.
  const b1pre = await mbox('b1');
  await page.mouse.dblclick(b1pre.x + b1pre.width / 2, b1pre.y + b1pre.height / 2);
  await page.waitForTimeout(900);
  const b1 = await mbox('b1');
  const a2 = await mbox('a2');
  await page.mouse.move(b1.x + b1.width / 2, b1.y + b1.height / 2);
  await page.mouse.down();
  await page.mouse.move(b1.x + 10, b1.y, { steps: 3 });
  await page.mouse.move(a2.x - 6, a2.y + a2.height / 2, { steps: 8 });
  const line = await page.locator('[data-insertion]').count();
  await page.mouse.up();
  await page.waitForTimeout(2600);
  const d1 = await readMoved();
  check('move: a drop into another row lands between two siblings, with a line while dragging', JSON.stringify(childIds(d1, 'rowA')) === '["a1","b1","a2"]' && childIds(d1, 'rowB').length === 0 && line === 1, JSON.stringify(childIds(d1, 'rowA')));
}
{
  // Option-drag a2 onto the front of the row: a copy lands there and the original stays.
  const a2pre = await mbox('a2');
  await page.mouse.dblclick(a2pre.x + a2pre.width / 2, a2pre.y + a2pre.height / 2);
  await page.waitForTimeout(900);
  const a2 = await mbox('a2');
  const a1 = await mbox('a1');
  await page.keyboard.down('Alt');
  await page.mouse.move(a2.x + a2.width / 2, a2.y + a2.height / 2);
  await page.mouse.down();
  await page.mouse.move(a1.x + 4, a1.y + a1.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.waitForTimeout(2600);
  const d2 = await readMoved();
  const kids = childIds(d2, 'rowA');
  check('move: Option-drag leaves the original and places a copy where it lands', kids.length === 4 && kids.includes('a2') && kids.filter((k) => k !== 'a2').length === 3, JSON.stringify(kids));
}
{
  // Cmd-drag: the element moves freely inside the column, and the order stays.
  const before = childIds(await readMoved(), 'root');
  const sn = await mbox('snapper');
  await page.mouse.click(sn.x + sn.width / 2, sn.y + sn.height / 2);
  await page.waitForTimeout(900);
  await page.keyboard.down('Meta');
  await page.mouse.move(sn.x + sn.width / 2, sn.y + sn.height / 2);
  await page.mouse.down();
  await page.mouse.move(sn.x + sn.width / 2 + 50, sn.y + sn.height / 2 + 30, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Meta');
  await page.waitForTimeout(2600);
  const d3 = await readMoved();
  const sEl = childIds(d3, 'root');
  check('move: Cmd-drag moves the element freely and keeps the order', /translate/.test(JSON.stringify(d3.boards[0].root.children.find((c) => c.id === 'snapper')?.style ?? {})) && JSON.stringify(sEl) === JSON.stringify(before), JSON.stringify(sEl));
}
// Snapping: drop the element so its centre is 2 px from the board's centre; it snaps onto it. With Ctrl held it does not.
const centreGap = async () => {
  const f = await page.locator('iframe[title="Screen 1"]').boundingBox();
  const s = await mbox('snapper');
  return { gap: s.x + s.width / 2 - (f.x + f.width / 2), zoom: f.width / 390 };
};
for (const [label, keys, want] of [['snap: an element snaps to the board centre', [], true], ['snap: Ctrl held turns snapping off', ['Control'], false]]) {
  const sn = await mbox('snapper');
  const f = await page.locator('iframe[title="Screen 1"]').boundingBox();
  const here = { x: sn.x + sn.width / 2, y: sn.y + sn.height / 2 };
  const target = { x: f.x + f.width / 2 + 2, y: here.y };
  await page.keyboard.down('Meta');
  for (const k of keys) await page.keyboard.down(k);
  await page.mouse.move(here.x, here.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 6 });
  const guides = await page.locator('[data-guide]').count();
  await page.mouse.up();
  for (const k of keys.slice().reverse()) await page.keyboard.up(k);
  await page.keyboard.up('Meta');
  await page.waitForTimeout(2600);
  const g = await centreGap();
  const onCentre = Math.abs(g.gap) <= 0.6;
  check(label, want ? onCentre && guides >= 1 : !onCentre && Math.abs(g.gap) > 1, `gap ${g.gap.toFixed(2)}px, guides ${guides}`);
}
await page.screenshot({ path: join(shots, 'move-1440-dark.png') });

// Floating bar: it floats over the selection, never moves the canvas, and runs its changes through the same change path.
const barId = await page.evaluate(async () => {
  const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'screen', title: 'E2E bar' }) })).json();
  const d = made.design;
  const ops = [['a', 20, 20], ['b', 140, 60], ['c', 40, 140]].map(([cid, x, y]) => ({
    op: 'insert', board: d.boards[0].id, at: { parent: 'root' },
    element: { id: cid, tag: 'div', style: { transform: `translate(${x}px, ${y}px)`, width: '60px', height: '40px', 'background-color': 'rgb(190, 220, 255)' }, children: [] },
  }));
  const r = await fetch(`/api/codesign/${d.id}/change`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: d.revision, by: 'person', ops, requestId: 'seed-bar' }) });
  return r.ok ? d.id : null;
});
const barDesign = () => page.evaluate(async (d) => (await (await fetch(`/api/codesign/${d}`)).json()).design, barId);
const rootIds = (d) => d.boards[0].root.children.map((c) => c.id);
await page.goto(`${base}/codesign/${barId}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
await frame().locator('[data-cid="c"]').waitFor({ timeout: 120000 });
await page.waitForTimeout(1500);
const clickEl = async (cid, shift = false) => {
  const b = await box(cid);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  if (shift) await page.keyboard.up('Shift');
  await page.waitForTimeout(900);
};
const canvasBox = () => page.locator('[data-testid="canvas"]').boundingBox();

const canvasBefore = await canvasBox();
await clickEl('a');
await page.waitForSelector('[data-selection-bar]', { timeout: 60000 });
const canvasAfter = await canvasBox();
check('bar: showing the floating bar does not move the canvas', Math.abs(canvasAfter.y - canvasBefore.y) < 1 && Math.abs(canvasAfter.height - canvasBefore.height) < 1, `top ${canvasBefore.y} to ${canvasAfter.y}`);
{
  const bar = await page.locator('[data-selection-bar]').boundingBox();
  const sel = await page.locator('[data-element="a"]').boundingBox();
  const vw = page.viewportSize().width;
  const above = bar.y + bar.height <= sel.y + 1;
  const below = bar.y >= sel.y + sel.height - 1;
  // Close to the selection (within 24 px) and centred on it, not parked in a corner.
  const gap = above ? sel.y - (bar.y + bar.height) : bar.y - (sel.y + sel.height);
  const centred = Math.abs(bar.x + bar.width / 2 - (sel.x + sel.width / 2)) <= 40;
  check('bar: sits just above or below the selection, centred on it, inside the window', (above || below) && gap <= 24 && centred && bar.x >= 0 && bar.x + bar.width <= vw, `bar ${Math.round(bar.x)},${Math.round(bar.y)} ${Math.round(bar.width)}x${Math.round(bar.height)}, gap ${Math.round(gap)}`);
}
// Align: two elements, then the left-edge button; the second moves to the first's left edge.
await clickEl('b', true);
await page.locator('[data-selection-bar]').getByLabel('Align left edges').click();
await page.waitForTimeout(3000);
{
  const b = (await barDesign()).boards[0].root.children.find((c) => c.id === 'b');
  check('align: Align left moves the second element to the first element’s left edge', (b?.style?.transform ?? '').startsWith('translate(20px'), b?.style?.transform ?? '');
}
// Group: Cmd+G wraps the two in one group; one Undo takes it back.
await page.keyboard.press('Control+g');
await page.waitForTimeout(3000);
{
  const d = await barDesign();
  const group = d.boards[0].root.children.find((c) => c.children?.length === 2 && c.children.every((k) => ['a', 'b'].includes(k.id)));
  check('group: Cmd+G wraps the two elements in one group', Boolean(group) && rootIds(d).length === 2, rootIds(d).join(','));
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(3000);
  check('group: one Undo puts them back in the board’s order', rootIds(await barDesign()).join(',') === 'a,b,c', rootIds(await barDesign()).join(','));
}
// Bring forward: a moves past b.
await page.keyboard.press('Escape');
await clickEl('a');
await page.keyboard.press('Control+]');
await page.waitForTimeout(3000);
check('order: Cmd+] brings the element forward one place', rootIds(await barDesign()).join(',') === 'b,a,c', rootIds(await barDesign()).join(','));
await page.keyboard.press('Control+z');
await page.waitForTimeout(3000);
// Lock: Shift+Cmd+L locks the element and a locked element cannot be moved.
await page.keyboard.press('Control+Shift+L');
await page.waitForTimeout(3000);
check('lock: Shift+Cmd+L locks the selected element', (await barDesign()).boards[0].root.children.find((c) => c.id === 'a')?.locked === true);
await page.keyboard.press('Control+Shift+L');
await page.waitForTimeout(3000);
check('lock: Shift+Cmd+L again unlocks it', !(await barDesign()).boards[0].root.children.find((c) => c.id === 'a')?.locked);
// The bar is not drawn while a drag runs, and comes back when it ends.
{
  const b = await box('c');
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForTimeout(900);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 30, b.y + b.height / 2 + 10, { steps: 5 });
  const during = await page.locator('[data-selection-bar]').count();
  await page.mouse.up();
  await page.waitForTimeout(1500);
  check('bar: hidden while an element is dragged, back when the drag ends', during === 0 && (await page.locator('[data-selection-bar]').count()) === 1, `during ${during}`);
}

// Insert: T, R, O and L add an element at the middle of the view, selected; text opens for typing at once.
const insId = await page.evaluate(async () => {
  const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'screen', title: 'E2E insert' }) })).json();
  return made.design.id;
});
const insDesign = () => page.evaluate(async (d) => (await (await fetch(`/api/codesign/${d}`)).json()).design, insId);
const insRoot = async () => (await insDesign()).boards[0].root;
await page.goto(`${base}/codesign/${insId}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
await page.waitForTimeout(2000);
await page.locator('[data-testid="canvas"]').click({ position: { x: 20, y: 20 } });
await page.keyboard.press('t');
await page.getByLabel('Words of the selected element').waitFor({ timeout: 60000 });
await page.getByLabel('Words of the selected element').fill('Hello insert');
await page.keyboard.press('Enter');
await page.waitForTimeout(3000);
{
  const kids = (await insRoot()).children;
  check('insert: T adds a text element that opens for typing, and the words are kept', kids.length === 1 && kids[0].tag === 'p' && kids[0].children?.[0]?.text === 'Hello insert', JSON.stringify(kids.map((k) => k.tag)));
}
await page.keyboard.press('r');
await page.waitForTimeout(2500);
{
  const kids = (await insRoot()).children;
  const rect = kids[1];
  const outline = await page.locator('[data-element]').first().boundingBox().catch(() => null);
  const canvas = await page.locator('[data-testid="canvas"]').boundingBox();
  const inside = outline && outline.x >= canvas.x && outline.y >= canvas.y && outline.x + outline.width <= canvas.x + canvas.width && outline.y + outline.height <= canvas.y + canvas.height;
  check('insert: R adds a rectangle in the accent colour, selected, inside the window', kids.length === 2 && rect?.style?.['background-color'] === 'var(--colour-accent)' && Boolean(inside), `${kids.length} elements, selected box ${outline ? Math.round(outline.width) + 'x' + Math.round(outline.height) : 'none'}`);
}
await page.getByLabel('Add a circle').click();
await page.waitForTimeout(2500);
{
  const kids = (await insRoot()).children;
  check('insert: the circle button adds a round element', kids.length === 3 && kids[2].style?.['border-radius'] === '50%', kids[2]?.style?.['border-radius'] ?? 'none');
}
await page.keyboard.press('Control+z');
await page.waitForTimeout(3000);
check('insert: one Undo takes back the last insert', (await insRoot()).children.length === 2);

// Boards: add one to the right, jump between boards with Option and the arrows, rename one with Enter.
const boardsId = await page.evaluate(async () => {
  const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'screen', title: 'E2E boards' }) })).json();
  return made.design.id;
});
const boardsDesign = () => page.evaluate(async (d) => (await (await fetch(`/api/codesign/${d}`)).json()).design, boardsId);
await page.goto(`${base}/codesign/${boardsId}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
await page.waitForTimeout(1500);
await page.getByLabel('Add a board').click();
await page.waitForTimeout(3000);
{
  const d = await boardsDesign();
  const [first, second] = d.boards;
  check('boards: Add a board puts a second board to the right of the first, the same size', d.boards.length === 2 && second.x >= first.x + first.w && second.w === first.w && second.h === first.h, `${second?.name} at ${second?.x}`);
}
const pressed = async (name) => (await page.getByRole('button', { name: `Board ${name}` }).getAttribute('aria-pressed')) === 'true';
await page.keyboard.press('Alt+ArrowLeft');
await page.waitForTimeout(600);
check('boards: Option+Left selects the board before', (await pressed('Screen 1')) && !(await pressed('Screen 2')));
await page.keyboard.press('Alt+ArrowRight');
await page.waitForTimeout(600);
check('boards: Option+Right selects the next board', await pressed('Screen 2'));
await page.keyboard.press('Enter');
await page.getByLabel('Board name').waitFor({ timeout: 30000 });
await page.getByLabel('Board name').fill('Checkout');
await page.keyboard.press('Enter');
await page.waitForTimeout(3000);
check('boards: Enter opens the name, and Enter saves the new name', (await boardsDesign()).boards[1]?.name === 'Checkout');

// Help and speech: ? opens the list of keys, Escape closes it; each change is said in words in the live line.
await page.locator('[data-testid="canvas"]').click({ position: { x: 30, y: 30 } });
await page.keyboard.press('?');
await page.getByRole('dialog').waitFor({ timeout: 30000 });
{
  const text = await page.getByRole('dialog').innerText();
  check('help: ? opens the list of keys with the arrange and insert keys', /Group the selected elements/.test(text) && /Add text/.test(text), `${text.length} characters`);
}
await page.keyboard.press('Escape');
await page.waitForTimeout(800);
check('help: Escape closes the list of keys', (await page.getByRole('dialog').count()) === 0);
await page.keyboard.press('r');
await page.waitForTimeout(2500);
{
  const said = await page.locator('[aria-live="polite"]').evaluateAll((nodes) => nodes.map((n) => n.textContent).join(' | '));
  check('speech: a change is said in words in the live line', /Added rectangle/.test(said), said);
}

// Text in place: the caret goes where the double-click was; a paste keeps the words only; Escape keeps the change in one Undo step.
{
  await page.keyboard.press('Escape');
  await page.keyboard.press('t');
  const seed = page.getByLabel('Words of the selected element');
  await seed.waitFor({ timeout: 60000 });
  await seed.fill('Hello design');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(2500);
  const words = async () => (await frame().locator('body').innerText()).replace(/\s+/g, ' ');
  const t = await page.locator('[data-element]').first().boundingBox();
  await page.mouse.dblclick(t.x + 8, t.y + t.height / 2);
  const field = page.getByLabel('Words of the selected element');
  await field.waitFor({ timeout: 60000 });
  await page.waitForTimeout(600);
  const caret = await field.evaluate((ta) => ({ start: ta.selectionStart, end: ta.selectionEnd, len: ta.value.length }));
  check('caret: a double-click at the start of the words puts the caret there, not at the end', caret.start === caret.end && caret.start <= 2 && caret.len === 12, JSON.stringify(caret));
  await field.evaluate((ta) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', 'Pa\u200bste\tthis');
    ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  const pasted = await field.inputValue();
  check('paste: keeps the words and drops the hidden character and the tab', pasted.includes('Paste this') && !pasted.includes('\u200b') && !pasted.includes('\t'), JSON.stringify(pasted));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(3000);
  check('escape: Escape keeps the change', (await words()).includes('Paste this'), await words());
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(3000);
  const back = await words();
  check('escape: one Undo takes the whole change back', back.includes('Hello design') && !back.includes('Paste this'), back);
}

// Deck: five slides open on the first, large, with the next peeking in; a phone opens fitted to the width; the view is kept.
const deckId = await page.evaluate(async () => {
  const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'slide', title: 'E2E deck' }) })).json();
  const d = made.design;
  const first = d.boards[0];
  const ops = [1, 2, 3, 4].map((i) => ({ op: 'board.add', board: { id: `slide-${i}`, name: `Slide ${i + 1}`, page: first.page, kind: 'slide', x: i * (first.w + 48), y: 0, w: first.w, h: first.h, root: { id: `root-${i}`, tag: 'div', style: { ...first.root.style }, children: [] } } }));
  await fetch(`/api/codesign/${d.id}/change`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: d.revision, by: 'person', ops, requestId: 'deck-seed' }) });
  return d.id;
});
await page.goto(`${base}/codesign/${deckId}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
await page.waitForTimeout(2000);
{
  const canvas = await page.locator('[data-testid="canvas"]').boundingBox();
  const firstBoard = await page.locator('[data-board]').first().boundingBox();
  const boards = await page.locator('[data-board]').all();
  const second = boards.length > 1 ? await boards[1].boundingBox() : null;
  check('deck: opens on the first slide large, with the next one showing at the edge', firstBoard.width >= canvas.width * 0.6 && second !== null && second.x < canvas.x + canvas.width, `first ${Math.round(firstBoard.width)}px, canvas ${Math.round(canvas.width)}px`);
  const bg = await page.locator('[data-testid="canvas"]').evaluate((n) => getComputedStyle(n).backgroundColor);
  check('canvas: the ground is a grey of its own in the theme, not the page white', bg !== 'rgb(255, 255, 255)', bg);
}
const zoomText = () => page.getByText(/^\d+%$/).first().innerText();
await page.keyboard.press('-');
await page.waitForTimeout(800);
const zoomed = await zoomText();
await page.reload({ waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
await page.waitForTimeout(2000);
check('view: the last view is kept when the design is opened again', (await zoomText()) === zoomed, `${zoomed} then ${await zoomText()}`);
await page.getByLabel('Arrange the boards in rows').click();
await page.waitForTimeout(3000);
{
  const d = await page.evaluate(async (d) => (await (await fetch(`/api/codesign/${d}`)).json()).design, deckId);
  const rows = new Set(d.boards.map((b) => b.y)).size;
  check('deck: Arrange in rows wraps five slides into two rows of four and one', rows === 2, `${rows} rows`);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(2500);
}
const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
await phone.goto(`${base}/codesign/${deckId}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await phone.waitForSelector('[data-board]', { timeout: 300000 });
await phone.waitForTimeout(2500);
{
  const pb = await phone.locator('[data-board]').first().boundingBox();
  const hasNav = (await phone.getByLabel('Boards', { exact: true }).count()) === 1;
  check('phone: opens on the first slide fitted to the width, with the board strip', Math.abs(pb.width - (390 - 32)) <= 3 && hasNav, `width ${Math.round(pb.width)}`);
  await phone.getByLabel('Next board').click();
  await phone.waitForTimeout(1500);
  const text = await phone.getByLabel('Boards', { exact: true }).innerText();
  check('phone: Next board moves to the second slide', /Slide 2|2 of 5/.test(text), text.replace(/\s+/g, ' '));
}
await phone.close();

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

// Speed: a board of 300 elements, one dragged with Meta held; the frame interval during the drag is written down.
{
  const speedPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await speedPage.goto(`${base}/codesign`, { waitUntil: 'domcontentloaded', timeout: 300000 });
  await speedPage.waitForSelector('h1:has-text("Design")', { timeout: 300000 });
  const speedId = await speedPage.evaluate(async () => {
    const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'screen', title: 'Speed 300' }) })).json();
    const d = made.design;
    const first = d.boards[0];
    const ops = [];
    for (let i = 0; i < 300; i++) {
      ops.push({ op: 'insert', board: first.id, at: { parent: first.root.id }, element: { id: `n${i}`, tag: 'div', style: { position: 'absolute', left: `${(i % 20) * 60 + 20}px`, top: `${Math.floor(i / 20) * 40 + 20}px`, width: '48px', height: '28px', 'background-color': 'var(--colour-accent)' }, children: [] } });
    }
    await fetch(`/api/codesign/${d.id}/change`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: d.revision, by: 'person', ops, requestId: 'speed-300' }) });
    return d.id;
  });
  await speedPage.goto(`${base}/codesign/${speedId}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
  await speedPage.waitForSelector('[data-board]', { timeout: 300000 });
  await speedPage.waitForTimeout(3000);
  const speedFrame = speedPage.frameLocator('iframe[title="Screen 1"]');
  await speedFrame.locator('[data-cid="n299"]').waitFor({ timeout: 120000 });
  const n0 = await speedFrame.locator('[data-cid="n0"]').boundingBox();
  const sx = n0.x + n0.width / 2;
  const sy = n0.y + n0.height / 2;
  await speedPage.mouse.click(sx, sy);
  await speedPage.waitForTimeout(500);
  await speedPage.evaluate(() => {
    window.__deltas = [];
    let last = null;
    window.__run = true;
    const tick = (t) => { if (last !== null) window.__deltas.push(t - last); last = t; if (window.__run) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await speedPage.keyboard.down('Meta');
  await speedPage.mouse.move(sx, sy);
  await speedPage.mouse.down();
  for (let i = 1; i <= 90; i++) await speedPage.mouse.move(sx + i * 2, sy + i);
  await speedPage.mouse.up();
  await speedPage.keyboard.up('Meta');
  await speedPage.waitForTimeout(300);
  const frames = await speedPage.evaluate(() => { window.__run = false; return window.__deltas.slice(5, -5).sort((a, b) => a - b); });
  const at = (p) => frames[Math.min(frames.length - 1, Math.floor(frames.length * p))];
  const moved = await speedFrame.locator('[data-cid="n0"]').boundingBox();
  const movedBy = Math.hypot(moved.x - n0.x, moved.y - n0.y);
  console.log(`speed: 300 elements, ${frames.length} frames, median ${at(0.5).toFixed(1)} ms, 95th ${at(0.95).toFixed(1)} ms, worst ${frames[frames.length - 1].toFixed(1)} ms`);
  check('speed: a 300-element board drags with frames under 16 ms (95th percentile)', frames.length > 30 && at(0.95) < 16 && movedBy > 50, `${at(0.95).toFixed(1)} ms, moved ${Math.round(movedBy)} px`);
  await speedPage.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
