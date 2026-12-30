/**
 * Real-browser check of Hand to Code: the design is written into a project folder, and Code Space opens on that project with
 * the request in the message box, not sent. Run against a running server:
 *   CODESIGN_BASE=http://localhost:3251 CODESIGN_PROJECTS=<folder for a test project> CODESIGN_SHOTS=<folder> node scripts/e2e/codesign-handoff.mjs
 * It creates its own design and a folder inside CODESIGN_PROJECTS, and only writes there.
 */
import { chromium } from 'playwright';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.CODESIGN_BASE ?? 'http://localhost:3251';
const projects = process.env.CODESIGN_PROJECTS;
const shots = process.env.CODESIGN_SHOTS ?? join(process.cwd(), 'codesign-handoff-shots');
if (!projects) throw new Error('Set CODESIGN_PROJECTS to a folder for the test project.');
const project = join(projects, 'shop-test');
mkdirSync(project, { recursive: true });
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
await page.waitForSelector('h1:has-text("Design")', { timeout: 300000 });
await page.evaluate((path) => localStorage.setItem('codoptic:recent-folders', JSON.stringify([{ path, openedAt: Date.now() }])), project);

const id = await page.evaluate(async () => {
  const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'screen', title: 'Shop login' }) })).json();
  const d = made.design;
  const ops = [{ op: 'insert', board: d.boards[0].id, at: { parent: 'root' }, element: { id: 'title', tag: 'h1', style: { margin: '0', 'font-size': '40px' }, children: [{ text: 'Sign in' }] } }];
  await fetch(`/api/codesign/${d.id}/change`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: d.revision, by: 'person', ops, requestId: 'seed-handoff-1' }) });
  return d.id;
});
await page.goto(`${base}/codesign/${id}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
await page.waitForTimeout(1500);

await page.getByRole('button', { name: 'Hand to Code', exact: true }).click();
const dialog = page.getByRole('dialog', { name: 'Hand to Code' });
await dialog.getByRole('radio', { name: /shop-test/ }).waitFor({ timeout: 60000 });
check('dialog: the recent project is listed', true);
const words = await dialog.locator('textarea').inputValue();
check('dialog: the request words name the brief in the package folder', /codesign-handoff\/.+\/BRIEF\.md/.test(words), words.slice(0, 90));
await page.screenshot({ path: join(shots, 'handoff-dialog-1440-light.png') });

await dialog.getByRole('button', { name: 'Send to Code', exact: true }).click();
await page.waitForURL('**/code-space', { timeout: 120000 });
check('send: Code Space opens after the package is written', page.url().endsWith('/code-space'), page.url());
const written = join(project, 'codesign-handoff');
const folders = existsSync(written) ? readdirSync(join(written, id)) : [];
const brief = folders.length ? join(written, id, folders[0], 'BRIEF.md') : '';
check('send: the package is in the project folder', brief !== '' && existsSync(brief), brief);
// The request reaches the message box once the project and its conversation are ready; poll for it.
let composer = '';
for (let i = 0; i < 60 && !composer; i += 1) {
  await page.waitForTimeout(500);
  composer = await page.evaluate(() => [...document.querySelectorAll('textarea, [contenteditable="true"]')].map((t) => ('value' in t ? t.value : t.textContent) ?? '').find((v) => /BRIEF\.md/.test(v)) ?? '');
}
await page.screenshot({ path: join(shots, 'handoff-codespace-1440-light.png') });
check('code space: the request is in the message box', /BRIEF\.md/.test(composer), composer.slice(0, 80));
const unsent = await page.getByText(/What should change in/).isVisible();
check('code space: the request is not sent (the conversation is still empty)', unsent);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
