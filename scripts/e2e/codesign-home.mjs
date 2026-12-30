/**
 * Real-browser check of the Design home: the box and its kinds, starting a design from the box into the editor with the words
 * in the chat (not sent), pictures on the cards, rename, copy, trash with undo, search, and a blank phone-sized design.
 *   CODESIGN_BASE=http://localhost:3251 CODESIGN_SHOTS=<folder> node scripts/e2e/codesign-home.mjs
 * It makes its own designs and only renames, copies or trashes those.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.CODESIGN_BASE ?? 'http://localhost:3251';
const shots = process.env.CODESIGN_SHOTS ?? join(process.cwd(), 'codesign-home-shots');
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(`${base}/codesign`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('h2:has-text("What would you like to design?")', { timeout: 300000 });
await page.waitForTimeout(3000);

// 1. The box, its kinds and its examples are there on a first visit.
check('box: the big question is the first thing in the box', (await page.getByRole('heading', { name: 'What would you like to design?' }).count()) === 1);
const kinds = await page.locator('input[type="radio"]').evaluateAll((els) => els.map((e) => e.closest('label')?.textContent?.trim()));
check('box: the six kinds are offered in plain words', kinds.join('|') === 'Slides|Document|Web page|App screens|Poster|Social picture', kinds.join('|'));
check('box: examples are offered to fill the box', (await page.getByRole('button', { name: 'A pitch deck of eight slides for a coffee subscription, with a bold accent colour', exact: true }).count()) === 1);
await page.screenshot({ path: join(shots, 'home-1440-light.png'), fullPage: true });

// 2. From the box to the editor in one step, with the words in the chat, not sent.
await page.getByRole('button', { name: 'A pitch deck of eight slides for a coffee subscription, with a bold accent colour', exact: true }).click();
check('box: an example fills the box and picks its kind', (await page.getByRole('radio', { name: 'Slides', exact: true }).isChecked()) === true);
await page.getByRole('button', { name: 'Start designing' }).click();
await page.waitForURL(/\/codesign\/[a-f0-9]{16}$/, { timeout: 120000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
await page.waitForTimeout(2000);
const chatWords = await page.evaluate(() => [...document.querySelectorAll('textarea, input[type="text"], input:not([type])')].map((t) => t.value).find((v) => /pitch deck/.test(v)) ?? '');
check('editor: the box words are in the chat, ready to send', /pitch deck of eight slides/.test(chatWords), chatWords.slice(0, 60));
const designId = page.url().split('/').pop();
const title = await page.evaluate(async (id) => (await (await fetch(`/api/codesign/${id}`)).json()).design.title, designId);
check('editor: the design is titled from the first eight words', title === 'A pitch deck of eight slides for a', title);
await page.screenshot({ path: join(shots, 'home-to-editor-1440-light.png') });

// 3. Back home: pictures on the cards, search, rename, copy, trash with undo.
await page.goto(`${base}/codesign`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('section[aria-label="Your designs"]', { timeout: 300000 });
const thumb = page.locator(`img[src*="${designId}/export/thumb"]`);
await thumb.waitFor({ timeout: 120000 });
const loaded = await thumb.evaluate(async (img) => { for (let i = 0; i < 100 && !img.complete; i += 1) await new Promise((r) => setTimeout(r, 200)); return img.complete && img.naturalWidth > 0; });
check('cards: the card shows a picture of the first board', loaded);
await page.screenshot({ path: join(shots, 'home-recent-1440-light.png'), fullPage: true });

await page.getByLabel('Search designs').fill('pitch deck');
await page.waitForTimeout(300);
const matches = await page.locator('section[aria-label="Your designs"] li').count();
const total = await page.evaluate(async () => (await (await fetch('/api/codesign')).json()).designs.length);
check('search: the list narrows to designs with those words', matches >= 1 && matches < total, `${matches} of ${total} shown`);
await page.getByLabel('Search designs').fill('');

// Only this run's card is touched: the card is the list item that links to the design the test made.
const card = page.locator('section[aria-label="Your designs"] li', { has: page.locator(`a[href="/codesign/${designId}"]`) });
const name = `Coffee pitch ${Date.now()}`;
await card.getByRole('button', { name: /Actions for/ }).click();
await page.getByRole('menuitem', { name: 'Rename' }).click();
await page.getByLabel(/Name for/).fill(name);
await page.getByRole('button', { name: 'Save', exact: true }).click();
await page.waitForTimeout(1500);
const renamed = await page.evaluate(async (id) => (await (await fetch(`/api/codesign/${id}`)).json()).design.title, designId);
check('rename: the new name is saved on the design', renamed === name, renamed);

await page.waitForTimeout(500);
const card2 = page.locator('section[aria-label="Your designs"] li', { has: page.locator(`a[href="/codesign/${designId}"]`) });
await card2.getByRole('button', { name: /Actions for/ }).click();
await page.getByRole('menuitem', { name: 'Duplicate' }).click();
await page.waitForTimeout(1500);
const copies = await page.evaluate(async (n) => (await (await fetch('/api/codesign')).json()).designs.filter((d) => d.title === `${n} copy`).length, name);
check('copy: Duplicate makes a copy named after the design', copies === 1, `${copies} copies`);

await page.waitForTimeout(500);
const card3 = page.locator('section[aria-label="Your designs"] li', { has: page.locator(`a[href="/codesign/${designId}"]`) });
await card3.getByRole('button', { name: /Actions for/ }).click();
await page.getByRole('menuitem', { name: 'Move to trash' }).click();
const toast = page.getByRole('status').filter({ hasText: 'is in the trash' });
await toast.waitFor({ timeout: 30000 });
check('trash: the design moves to the trash and says so', true);
await page.getByRole('button', { name: 'Undo', exact: true }).click();
await page.waitForTimeout(1500);
const back = await page.evaluate(async (id) => (await (await fetch(`/api/codesign/${id}`)).json()).design?.title ?? null, designId);
check('trash: Undo puts the design back', back === name, String(back));

// 4. A blank phone-sized design opens at 390 by 844.
await page.getByRole('button', { name: /Phone/ }).first().click();
await page.waitForURL(/\/codesign\/[a-f0-9]{16}$/, { timeout: 120000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
const blankSize = await page.evaluate(async () => {
  const id = location.pathname.split('/').pop();
  const d = (await (await fetch(`/api/codesign/${id}`)).json()).design;
  return [d.boards[0].w, d.boards[0].h];
});
check('blank: Phone makes a board of 390 by 844', blankSize[0] === 390 && blankSize[1] === 844, blankSize.join('x'));

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
