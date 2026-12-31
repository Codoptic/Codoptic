/**
 * Real-browser check of Codesign's place in the app: Cmd+K finds a design by its name and opens it, and the design
 * is in the Design page's list. Also the phone editor opens its chat panel at 390 wide.
 *   CODESIGN_BASE=http://localhost:3251 CODESIGN_SHOTS=<folder> node scripts/e2e/codesign-search.mjs
 * It makes its own design with a made-up name.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.CODESIGN_BASE ?? 'http://localhost:3251';
const shots = process.env.CODESIGN_SHOTS ?? join(process.cwd(), 'codesign-search-shots');
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
};

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
const page = await context.newPage();
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));

await page.goto(`${base}/codesign`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('h2:has-text("What would you like to design?")', { timeout: 300000 });
const name = `Harbour menu ${Date.now().toString(36)}`;
const id = await page.evaluate(async (title) => {
  const d = (await (await fetch('/api/codesign', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'empty', title }) })).json()).design;
  return d.id;
}, name);

// Cmd+K from the Design page finds the design by its name and opens it.
await page.reload({ waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('h2:has-text("What would you like to design?")', { timeout: 300000 });
await page.waitForTimeout(2500);
await page.keyboard.press('Meta+k');
const search = page.getByRole('combobox', { name: 'Search actions' });
await search.waitFor({ timeout: 60000 });
await search.fill('Harbour menu');
await page.waitForTimeout(400);
const option = page.getByRole('option', { name: `Open ${name}` });
check('palette: the design is listed by its name under Designs', (await option.count()) === 1, await option.count() + ' match');
await page.screenshot({ path: join(shots, 'palette-designs-1440-light.png') });
await page.keyboard.press('Enter');
await page.waitForURL(new RegExp(`/codesign/${id}$`), { timeout: 120000 });
check('palette: Enter opens the design', page.url().endsWith(`/codesign/${id}`), page.url());

// The design is in the Design page's list with its name.
await page.goto(`${base}/codesign`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('h2:has-text("What would you like to design?")', { timeout: 300000 });
await page.waitForTimeout(2000);
check('list: the design is on the Design page', (await page.locator(`a[href="/codesign/${id}"]`).count()) >= 1);

// Phone: the editor's chat panel opens at 390 wide.
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', hasTouch: true, isMobile: true });
const mobile = await phone.newPage();
await mobile.goto(`${base}/codesign/${id}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await mobile.waitForSelector('section[aria-label]', { timeout: 300000 });
await mobile.waitForTimeout(2000);
await mobile.getByRole('button', { name: 'Show the panel' }).first().click();
await mobile.waitForTimeout(800);
const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('phone: with the chat open, nothing scrolls sideways', overflow <= 0, `${overflow}px`);
await mobile.screenshot({ path: join(shots, 'design-chat-390-light.png') });

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
await phone.close();
await browser.close();
process.exit(failed.length ? 1 : 0);
