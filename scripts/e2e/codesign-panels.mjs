/**
 * Real-browser check of the Codesign side panels: Properties first, then the rest as they are built.
 * Run against a server started with CODOPTIC_STATE_DIR set to a temporary folder, after `codesign-panels-seed.ts`:
 *   CODESIGN_BASE=http://127.0.0.1:3261 CODESIGN_ID=<id> CODESIGN_SHOTS=<folder> node scripts/e2e/codesign-panels.mjs
 * It changes only the seeded design.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.CODESIGN_BASE ?? 'http://127.0.0.1:3261';
const id = process.env.CODESIGN_ID;
const shots = process.env.CODESIGN_SHOTS ?? join(process.cwd(), 'codesign-panels-shots');
if (!id) throw new Error('Set CODESIGN_ID to the seeded design id.');
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
};

const browser = await chromium.launch();
async function open(theme) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript((t) => {
    // Only the editor page has storage; the sandboxed board frames do not.
    if (window.top !== window) return;
    localStorage.setItem('codoptic:ui-preferences:v1', JSON.stringify({ theme: t }));
  }, theme);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  return { page, context };
}
const getDesign = (page) => page.evaluate(async (d) => (await (await fetch(`/api/codesign/${d}`)).json()).design, id);
const findEl = (root, pred) => {
  let hit = null;
  const walk = (n) => {
    if (!n || hit) return;
    if (n.tag && pred(n)) hit = n;
    (n.children ?? []).forEach((c) => c.tag && walk(c));
  };
  walk(root);
  return hit;
};

const { page, context } = await open('dark');
await page.goto(`${base}/codesign/${id}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
const frame = page.frameLocator('iframe[title="Home"]');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await page.waitForTimeout(1200);
const d0 = await getDesign(page);
const heading = findEl(d0.boards[0].root, (n) => n.tag === 'h1');
const boardBox = await frame.locator(`[data-cid="${heading.id}"]`).boundingBox();

// 1. Select the heading, open the Properties tab.
await page.mouse.click(boardBox.x + 8, boardBox.y + boardBox.height / 2);
await page.getByRole('button', { name: 'Show the panel' }).click();
await page.getByRole('tab', { name: 'Properties' }).click();
await page.waitForSelector('section[aria-label="Properties"] h2', { timeout: 60000 });
check('select: the Properties tab shows the selected heading', (await page.locator('section[aria-label="Properties"] h2').textContent())?.length > 0);
check('fields: position, layout, text, fill and the other groups are there', (await page.locator('section[aria-label="Properties"] h3').count()) >= 8);
await page.screenshot({ path: join(shots, 'properties-1440-dark-open.png') });

// 2. Type a font size and press Enter: one change, saved.
const size = page.getByLabel('Size', { exact: true });
await size.click();
await size.fill('52');
await size.press('Enter');
await page.waitForTimeout(2500);
const afterType = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('typing: Enter sets the font size on the element', /^52px$/.test(afterType?.style?.['font-size'] ?? ''), afterType?.style?.['font-size'] ?? 'none');

// 3. Arrow keys step the value, ten with Shift.
await size.focus();
await page.keyboard.press('ArrowUp');
await page.keyboard.press('Shift+ArrowUp');
await page.waitForTimeout(2500);
const afterArrow = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('arrows: Up adds one and Shift+Up adds ten', afterArrow?.style?.['font-size'] === '63px', afterArrow?.style?.['font-size'] ?? 'none');

// 4. One Undo (the toolbar's Take back) takes the arrow presses back as one step.
await page.getByRole('button', { name: 'Take back' }).click();
await page.waitForTimeout(2500);
const afterUndo = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('history: one Take back undoes the run of arrow presses', afterUndo?.style?.['font-size'] === '52px', afterUndo?.style?.['font-size'] ?? 'none');

// 5. Drag on a label scrubs the value and is one step.
const dragLabel = page.getByText('Line height', { exact: true });
const lb = await dragLabel.boundingBox();
await page.mouse.move(lb.x + 4, lb.y + lb.height / 2);
await page.mouse.down();
await page.mouse.move(lb.x + 30, lb.y + lb.height / 2, { steps: 6 });
await page.mouse.move(lb.x + 50, lb.y + lb.height / 2, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(2500);
const afterDrag = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('drag: dragging the Line height label changes the value', (afterDrag?.style?.['line-height'] ?? '') !== '', afterDrag?.style?.['line-height'] ?? 'none');
await page.getByRole('button', { name: 'Take back' }).click();
await page.waitForTimeout(2500);
const afterDragUndo = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('drag: one Take back undoes the whole drag', (afterDragUndo?.style?.['line-height'] ?? '') === (afterUndo?.style?.['line-height'] ?? ''), afterDragUndo?.style?.['line-height'] ?? 'none');

// 6. A colour from the design's palette, then detach it to a plain value.
const fill = page.locator('section[aria-label="Fill"]');
await fill.getByRole('button', { name: /^Use / }).first().click();
await page.waitForTimeout(2500);
const afterToken = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('tokens: a palette colour is saved as the token', /^var\(--/.test(afterToken?.style?.['background-color'] ?? ''), afterToken?.style?.['background-color'] ?? 'none');
// The font uses a token: the switch names it, and choosing Custom value detaches it to a plain value that can be typed.
const fontSwitch = page.getByLabel('Font token');
check('tokens: a font that comes from a token is switched by name', (await fontSwitch.count()) === 1 && (await fontSwitch.inputValue()) !== '', await fontSwitch.count() ? await fontSwitch.inputValue() : 'no switch');
await fontSwitch.selectOption('');
await page.waitForTimeout(2000);
const detached = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('tokens: Custom value detaches the font to a plain value', !/^var\(/.test(detached?.style?.['font-family'] ?? 'var') && (detached?.style?.['font-family'] ?? '') !== '', detached?.style?.['font-family'] ?? 'none');
await page.screenshot({ path: join(shots, 'properties-1440-dark-tokens.png') });


// Tokens: changing a colour token changes the board on the canvas; one Take back puts it back.
await page.getByRole('tab', { name: 'Tokens' }).click();
const accentInput = page.getByLabel('Value of colour-accent');
await accentInput.waitFor({ timeout: 60000 });
const accentBefore = (await getDesign(page)).tokens.find((t) => t.name === 'colour-accent').value;
const d1 = await getDesign(page);
const usesAccent = [];
const scan = (n) => { if (!n || !n.tag) return; for (const [prop, v] of Object.entries(n.style ?? {})) if (/var\(--colour-accent\)/.test(v)) usesAccent.push({ id: n.id, prop }); (n.children ?? []).forEach(scan); };
d1.boards.forEach((b) => scan(b.root));
const sample = usesAccent.find((u) => u.prop === 'background-color' || u.prop === 'color');
await accentInput.fill('#ff0000');
await accentInput.press('Enter');
await page.waitForTimeout(2500);
const accentNow = (await getDesign(page)).tokens.find((t) => t.name === 'colour-accent').value;
check('tokens: changing a colour value saves the new value', accentNow === '#ff0000', accentNow);
if (sample) {
  const prop = sample.prop === 'background-color' ? 'backgroundColor' : 'color';
  const computed = await frame.locator(`[data-cid="${sample.id}"]`).evaluate((el, p) => getComputedStyle(el)[p], prop);
  check('tokens: the board shows the new colour where the token is used', computed === 'rgb(255, 0, 0)', computed);
} else check('tokens: the board shows the new colour where the token is used', false, 'no element uses the token');
await page.getByRole('button', { name: 'Take back' }).click();
await page.waitForTimeout(2500);
const accentBack = (await getDesign(page)).tokens.find((t) => t.name === 'colour-accent').value;
check('tokens: one Take back puts the colour back', accentBack === accentBefore, accentBack);
await page.screenshot({ path: join(shots, 'tokens-1440-dark.png') });

await page.getByRole('button', { name: 'Hide the panel' }).click().catch(() => {});
await context.close();

// Light theme, same panel.
const light = await open('light');
await light.page.goto(`${base}/codesign/${id}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await light.page.waitForSelector('[data-board]', { timeout: 300000 });
await light.page.frameLocator('iframe[title="Home"]').locator('h1').first().waitFor({ timeout: 120000 });
await light.page.waitForTimeout(1200);
const lbox = await light.page.frameLocator('iframe[title="Home"]').locator(`[data-cid="${heading.id}"]`).boundingBox();
await light.page.mouse.click(lbox.x + 8, lbox.y + lbox.height / 2);
await light.page.getByRole('button', { name: 'Show the panel' }).click();
await light.page.getByRole('tab', { name: 'Properties' }).click();
await light.page.waitForSelector('section[aria-label="Properties"] h2', { timeout: 60000 });
await light.page.screenshot({ path: join(shots, 'properties-1440-light.png') });
await light.context.close();

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
