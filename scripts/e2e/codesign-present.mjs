/**
 * Real-browser check of presenting: slides with keys and clicks and progress, the speaker's notes window kept in step,
 * a prototype that follows its links with back, and a web page at three widths. Escape leaves each time.
 *   CODESIGN_BASE=http://localhost:3251 CODESIGN_SHOTS=<folder> node scripts/e2e/codesign-present.mjs
 * It makes its own designs with made-up words and changes nothing else.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.CODESIGN_BASE ?? 'http://localhost:3251';
const shots = process.env.CODESIGN_SHOTS ?? join(process.cwd(), 'codesign-present-shots');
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

// Makes a design with boards in one change, through the same routes the app uses.
async function makeDesign(kind, title, boards) {
  return page.evaluate(
    async ({ kind, title, boards }) => {
      const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'empty', title }) })).json();
      const d = made.design;
      const pageId = d.pages[0].id;
      const ops = boards.map((b) => ({ op: 'board.add', board: { ...b, page: pageId } }));
      const res = await fetch(`/api/codesign/${d.id}/change`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ base: d.revision, by: 'person', ops, requestId: `present-${Math.random().toString(36).slice(2)}` }),
      });
      return { id: d.id, status: res.status, body: await res.json().catch(() => null), kind };
    },
    { kind, title, boards },
  );
}

const frameRoot = (id, name, w, h, children) => ({
  id,
  name,
  kind: id.startsWith('s') ? 'slide' : 'screen',
  x: 0,
  y: 0,
  w,
  h,
  root: { id: 'root', tag: 'div', style: { width: `${w}px`, height: `${h}px`, background: '#ffffff', color: '#111111', padding: '48px', display: 'flex', 'flex-direction': 'column', gap: '24px' }, children },
});

const slidesBoards = ['One', 'Two', 'Three'].map((word, i) => ({
  id: `s${i + 1}`,
  name: `Slide ${i + 1}`,
  kind: 'slide',
  x: 0,
  y: 0,
  w: 1280,
  h: 720,
  root: { id: 'root', tag: 'div', style: { width: '1280px', height: '720px', background: '#ffffff', color: '#111111', padding: '64px' }, children: [{ id: 'title', tag: 'h1', style: { 'font-size': '64px' }, children: [{ text: `Slide ${word}` }] }] },
}));
const slides = await makeDesign('slide', 'Present check slides', slidesBoards);
check('setup: the slides design is made with its boards', slides.status === 200, `status ${slides.status}`);

const protoBoards = [
  { id: 'login', name: 'Login', kind: 'screen', x: 0, y: 0, w: 390, h: 844, root: { id: 'root', tag: 'div', style: { 'box-sizing': 'border-box', width: '390px', height: '844px', background: '#ffffff', color: '#111111', padding: '32px', display: 'flex', 'flex-direction': 'column', gap: '16px' }, children: [{ id: 'open-home', tag: 'button', style: { padding: '16px' }, interactions: [{ on: 'press', do: 'go', board: 'home' }], children: [{ text: 'Open home' }] }] } },
  { id: 'home', name: 'Home', kind: 'screen', x: 0, y: 0, w: 390, h: 844, root: { id: 'root', tag: 'div', style: { 'box-sizing': 'border-box', width: '390px', height: '844px', background: '#eef2ff', color: '#111111', padding: '32px', display: 'flex', 'flex-direction': 'column', gap: '16px' }, children: [{ id: 'hello', tag: 'h1', style: {}, children: [{ text: 'Welcome home' }] }, { id: 'back-btn', tag: 'button', style: { padding: '16px' }, interactions: [{ on: 'press', do: 'back' }], children: [{ text: 'Go back' }] }] } },
];
const proto = await makeDesign('screen', 'Present check prototype', protoBoards);
check('setup: the prototype design is made with its screens', proto.status === 200, `status ${proto.status}`);

// 1. Slides: keys move through the board, progress is in words, Escape leaves.
await page.goto(`${base}/codesign/${slides.id}/present`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[role="progressbar"]', { timeout: 300000 });
await page.waitForTimeout(1500);
const valueText = async () => page.locator('[role="progressbar"]').getAttribute('aria-valuetext');
check('slides: the show opens on the first board', (await valueText()) === '1 of 3', String(await valueText()));
await page.keyboard.press('ArrowRight');
check('slides: the right arrow goes to the next board', (await valueText()) === '2 of 3', String(await valueText()));
await page.keyboard.press('Space');
check('slides: space goes on too', (await valueText()) === '3 of 3', String(await valueText()));
await page.keyboard.press('ArrowLeft');
check('slides: the left arrow goes back', (await valueText()) === '2 of 3', String(await valueText()));
await page.keyboard.press('End');
check('slides: End goes to the last board', (await valueText()) === '3 of 3', String(await valueText()));
await page.keyboard.press('Home');
check('slides: Home goes to the first board', (await valueText()) === '1 of 3', String(await valueText()));
const click = page.locator('[role="presentation"]');
const box = await click.boundingBox();
await page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2);
check('slides: a click on the right goes on', (await valueText()) === '2 of 3', String(await valueText()));
await page.mouse.click(box.x + box.width * 0.1, box.y + box.height / 2);
check('slides: a click on the left third goes back', (await valueText()) === '1 of 3', String(await valueText()));
await page.screenshot({ path: join(shots, 'present-slides-1440-light.png') });
await page.keyboard.press('Escape');
await page.waitForURL(new RegExp(`/codesign/${slides.id}$`), { timeout: 120000 });
check('slides: Escape leaves to the design', page.url().endsWith(`/codesign/${slides.id}`), page.url());

// 2. The speaker's notes window stays in step with the presenter, both ways.
await page.goto(`${base}/codesign/${slides.id}/present`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[role="progressbar"]', { timeout: 300000 });
const notes = await context.newPage();
notes.on('pageerror', (e) => console.log('NOTESERROR', e.message));
await notes.goto(`${base}/codesign/${slides.id}/present?view=notes`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await notes.waitForSelector('main[aria-label="Speaker notes"]', { timeout: 300000 });
await notes.waitForTimeout(1500);
await page.bringToFront();
await page.keyboard.press('ArrowRight');
await page.waitForTimeout(800);
const notesHeader = await notes.locator('main[aria-label="Speaker notes"] header p').textContent();
check('notes: the notes window follows the presenter to slide 2', notesHeader.includes('2 of 3'), notesHeader);
await notes.getByRole('button', { name: 'Next board' }).click();
await page.waitForTimeout(800);
check('notes: the notes window moves the presenter on to slide 3', (await valueText()) === '3 of 3', String(await valueText()));
await notes.screenshot({ path: join(shots, 'present-notes-1440-light.png') });
await notes.close();
await page.keyboard.press('Escape');
await page.waitForURL(new RegExp(`/codesign/${slides.id}$`), { timeout: 120000 });

// 3. A prototype follows its links, goes back, and keeps its device frame.
await page.goto(`${base}/codesign/${proto.id}/present`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[role="progressbar"]', { timeout: 300000 });
await page.waitForTimeout(2000);
check('prototype: it opens on the first screen', (await valueText()) === '1 of 2', String(await valueText()));
const frame = page.frameLocator('iframe[title="Login"]');
await frame.getByRole('button', { name: 'Open home' }).click({ timeout: 60000 });
await page.waitForTimeout(800);
check('prototype: a press follows the link to the next screen', (await valueText()) === '2 of 2', String(await valueText()));
await page.screenshot({ path: join(shots, 'present-prototype-1440-light.png') });
// A person moves the pointer; the bars fade after two seconds without movement and return on movement.
await page.mouse.move(400, 300);
await page.mouse.move(420, 320);
await page.getByRole('button', { name: 'Back', exact: true }).click();
check('prototype: Back returns to the screen before', (await valueText()) === '1 of 2', String(await valueText()));
// The bars fade after two seconds without movement and come back on movement.
// Focus inside the bars keeps them shown for keyboard users; the check moves focus out first.
await page.evaluate(() => document.activeElement?.blur());
await page.waitForTimeout(2800);
const barOpacity = () => page.locator('[role="progressbar"]').first().evaluate((el) => getComputedStyle(el.closest('[class*="transition-opacity"]')).opacity);
check('bars: they fade after two seconds without movement', (await barOpacity()) === '0', `${await barOpacity()} focus=${await page.evaluate(() => document.activeElement?.tagName + ' ' + (document.activeElement?.getAttribute('aria-label') ?? ''))}`);
await page.mouse.move(500, 360);
await page.mouse.move(520, 380);
await page.waitForTimeout(400);
check('bars: they come back on movement', (await barOpacity()) === '1', await barOpacity());
await page.keyboard.press('Escape');
await page.waitForURL(new RegExp(`/codesign/${proto.id}$`), { timeout: 120000 });
check('prototype: Escape leaves to the design', page.url().endsWith(`/codesign/${proto.id}`), page.url());

// 4. A web page at desktop, tablet and phone widths.
await page.goto(`${base}/codesign/${slides.id}/present?mode=web`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[role="progressbar"]', { timeout: 300000 });
await page.waitForTimeout(1500);
for (const [label, expect] of [['Phone', 390], ['Tablet', 768], ['Desktop', 1440]]) {
  await page.getByRole('radio', { name: label }).check({ force: true });
  await page.waitForTimeout(500);
  const w = await page.locator('iframe').first().evaluate((el) => el.style.width);
  check(`web: the page is shown at ${label} width`, w === `${expect}px`, w);
  if (label === 'Phone') await page.screenshot({ path: join(shots, 'present-web-phone-1440-light.png') });
}
await page.keyboard.press('Escape');
await page.waitForURL(new RegExp(`/codesign/${slides.id}$`), { timeout: 120000 });
check('web: Escape leaves to the design', page.url().endsWith(`/codesign/${slides.id}`), page.url());

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
