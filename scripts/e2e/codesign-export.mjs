/**
 * Real-browser check of the Codesign Export dialog: a PDF and a PowerPoint saved to disk, the plain notes, cancel while a
 * request is still running, and Escape. Run against a running server:
 *   CODESIGN_BASE=http://localhost:3251 CODESIGN_EXPORTS=<folder> CODESIGN_SHOTS=<folder> node scripts/e2e/codesign-export.mjs
 * It creates its own design and only reads and writes that design.
 */
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.CODESIGN_BASE ?? 'http://localhost:3251';
const exportsDir = process.env.CODESIGN_EXPORTS ?? join(process.cwd(), 'codesign-export-files');
const shots = process.env.CODESIGN_SHOTS ?? join(process.cwd(), 'codesign-export-shots');
mkdirSync(exportsDir, { recursive: true });
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', acceptDownloads: true });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(`${base}/codesign`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('h1:has-text("Design")', { timeout: 300000 });

// Setup: a design with three boards; the first holds a heading, a rounded card and a paragraph.
const id = await page.evaluate(async () => {
  const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'screen', title: 'E2E export: Quarterly plan / draft' }) })).json();
  const d = made.design;
  const b1 = d.boards[0].id;
  const ops = [
    { op: 'insert', board: b1, at: { parent: 'root' }, element: { id: 'title', tag: 'h1', style: { margin: '0', color: 'rgb(20, 20, 20)', 'font-size': '40px' }, children: [{ text: 'Hello export' }] } },
    { op: 'insert', board: b1, at: { parent: 'root' }, element: { id: 'card', tag: 'div', style: { width: '200px', height: '100px', 'border-radius': '12px', 'background-color': 'rgb(190, 220, 255)' }, children: [] } },
    { op: 'insert', board: b1, at: { parent: 'root' }, element: { id: 'body', tag: 'p', style: { margin: '0', color: 'rgb(60, 60, 60)' }, children: [{ text: 'Some body words' }] } },
    { op: 'board.add', board: { id: 'e2eb2', name: 'Login', page: d.pages[0].id, kind: 'screen', x: 1000, y: 0, w: 400, h: 300, root: { id: 'root2', tag: 'div', style: { padding: '24px' }, children: [{ text: 'Log in' }] } } },
    { op: 'board.add', board: { id: 'e2eb3', name: 'Settings', page: d.pages[0].id, kind: 'screen', x: 1000, y: 400, w: 400, h: 300, root: { id: 'root3', tag: 'div', style: { padding: '24px' }, children: [{ text: 'Settings' }] } } },
  ];
  const r = await fetch(`/api/codesign/${d.id}/change`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: d.revision, by: 'person', ops, requestId: 'seed-export-1' }) });
  return r.ok ? d.id : null;
});
check('setup: a design with three boards was made', Boolean(id), id ?? '');

await page.goto(`${base}/codesign/${id}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
await page.waitForTimeout(1500);

// 1. The Export command opens the dialog with the formats in plain words.
await page.getByRole('button', { name: 'Export', exact: true }).click();
const dialog = page.getByRole('dialog', { name: 'Export' });
await dialog.waitFor({ timeout: 30000 });
const labels = await dialog.locator('input[type="radio"]').evaluateAll((els) => els.map((e) => e.closest('label')?.textContent?.trim()));
check('dialog: formats are named in plain words', labels.includes('PDF, for printing or sharing') && labels.includes('PowerPoint, one slide per board'), labels.join(' | '));
await page.screenshot({ path: join(shots, 'export-dialog-1440-light.png') });

// 2. A PDF of one chosen board: the file downloads, is a PDF, and is named after the design.
await dialog.getByLabel('Only the ones I choose').check();
await dialog.getByLabel('Login').uncheck();
await dialog.getByLabel('Settings').uncheck();
const pdfDownload = page.waitForEvent('download', { timeout: 120000 });
await dialog.getByRole('button', { name: 'Export One board' }).click();
const pdf = await pdfDownload;
const pdfPath = join(exportsDir, pdf.suggestedFilename());
await pdf.saveAs(pdfPath);
const pdfHead = readFileSync(pdfPath).subarray(0, 5).toString('latin1');
check('pdf: the file is saved, is a PDF, and is named after the design', pdfHead === '%PDF-' && /^E2E export/.test(pdf.suggestedFilename()), `${pdf.suggestedFilename()} ${statSync(pdfPath).size} bytes`);
check('pdf: the file name is safe (no slash, colon or question mark)', !/[\/:?]/.test(pdf.suggestedFilename()), pdf.suggestedFilename());
const savedText = await dialog.getByRole('status').first().textContent();
check('pdf: the dialog says where it was saved', /Saved as/.test(savedText ?? ''), savedText ?? '');
await page.screenshot({ path: join(shots, 'export-done-1440-light.png') });

// 2b. All three boards: they are three sizes, so the PDFs come as one ZIP and the dialog says why.
await dialog.getByRole('button', { name: 'Export again' }).click();
await dialog.getByLabel('All boards (3)').check();
const zipDownload = page.waitForEvent('download', { timeout: 120000 });
await dialog.getByRole('button', { name: 'Export Three boards' }).click();
const zip = await zipDownload;
const zipPath = join(exportsDir, zip.suggestedFilename());
await zip.saveAs(zipPath);
check('zip: boards of different sizes come as one ZIP', zip.suggestedFilename().endsWith('.zip') && readFileSync(zipPath).subarray(0, 2).toString('latin1') === 'PK', zip.suggestedFilename());
await dialog.getByText('separate PDF inside one ZIP file').waitFor({ timeout: 30000 });
await page.screenshot({ path: join(shots, 'export-zip-note-1440-light.png') });

// 3. PowerPoint: the rounded card is kept as a picture and the dialog says so in plain words.
await dialog.getByRole('button', { name: 'Export again' }).click();
await dialog.getByLabel('PowerPoint, one slide per board').check();
const pptxDownload = page.waitForEvent('download', { timeout: 120000 });
await dialog.getByRole('button', { name: 'Export Three boards' }).click();
const pptx = await pptxDownload;
const pptxPath = join(exportsDir, pptx.suggestedFilename());
await pptx.saveAs(pptxPath);
// These boards span more than one size, so PowerPoint comes as a ZIP with one .pptx per size.
check('pptx: the file is a ZIP of PowerPoint files, one per size', readFileSync(pptxPath).subarray(0, 2).toString('latin1') === 'PK' && (pptx.suggestedFilename().endsWith('.pptx') || (pptx.suggestedFilename().endsWith('.zip') && readFileSync(pptxPath).toString('latin1').includes('.pptx'))), pptx.suggestedFilename());
await dialog.getByText('kept as a picture').waitFor({ timeout: 30000 });
const notes = await dialog.locator('ul li').allTextContents();
check('pptx: the note says the rounded shape was kept as a picture', notes.some((n) => /rounded shape was kept as a picture/.test(n)), notes.join(' | '));
await page.screenshot({ path: join(shots, 'export-pptx-notes-1440-light.png') });

// 4. Cancel while the request is still running: the dialog goes back to the form with no error.
await dialog.getByRole('button', { name: 'Export again' }).click();
await dialog.getByLabel('PNG picture, 2x, sharper').check();
await page.route('**/api/codesign/*/export', async (route) => {
  await new Promise((done) => setTimeout(done, 2500));
  await route.continue();
});
await dialog.getByRole('button', { name: 'Export Three boards' }).click();
await dialog.getByRole('button', { name: 'Cancel', exact: true }).waitFor({ timeout: 10000 });
await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
await dialog.getByRole('radio', { name: /PNG picture, 2x/ }).waitFor({ timeout: 10000 });
const alertCount = await dialog.getByRole('alert').count();
check('cancel: Cancel returns to the form with no error', alertCount === 0);
await page.unroute('**/api/codesign/*/export');

// 5. Escape closes the dialog.
await page.keyboard.press('Escape');
check('escape: Escape closes the dialog', (await page.getByRole('dialog', { name: 'Export' }).count()) === 0);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
