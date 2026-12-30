/**
 * Builds one labelled contact sheet per family from the gallery PNGs, into the bench folder.
 * Run after the gallery: GALLERY_FAMILY is not needed; it reads every family folder that exists.
 * Usage: ./node_modules/.bin/tsx lib/codesign/layouts/__tests__/contact.ts
 */
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { closeBrowser, openBrowser } from '../../look/draw';

const OUT = join(homedir(), 'Downloads', 'codoptic-agent-bench', 'codesign-layouts');
const FAMILIES = ['slide', 'report', 'poster', 'social', 'phone', 'web', 'dashboard', 'price', 'certificate'];

async function main(): Promise<void> {
  const browser = await openBrowser();
  try {
    for (const family of FAMILIES) {
      const dir = join(OUT, family);
      if (!existsSync(dir)) continue;
      // One typical board per layout and size, from the first theme that drew it.
      const files = readdirSync(dir).filter((f) => f.endsWith('__typical.png')).sort();
      const seen = new Set<string>();
      const cells: string[] = [];
      for (const f of files) {
        const [layout, size, theme] = f.replace('.png', '').split('__');
        const key = `${layout}__${size}`;
        if (seen.has(key)) continue;
        seen.add(key);
        cells.push(`<figure><img src="${family}/${f}"><figcaption>${layout} · ${size} · ${theme}</figcaption></figure>`);
      }
      const html = `<!doctype html><meta charset="utf-8"><title>${family} contact sheet</title>
<style>body{margin:0;padding:24px;font:14px system-ui;background:#fff;color:#111}h1{font-size:18px;margin:0 0 16px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:18px}figure{margin:0}img{width:100%;border:1px solid #ccc;display:block}
figcaption{margin-top:6px;font-size:12px;color:#333}</style>
<h1>Codesign layouts: ${family} (${cells.length} layouts, typical content)</h1><div class="grid">${cells.join('')}</div>`;
      const htmlPath = join(OUT, `contact-${family}.html`);
      writeFileSync(htmlPath, html);
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      await page.goto(`file://${htmlPath}`, { waitUntil: 'load' });
      await page.screenshot({ path: join(OUT, `contact-${family}.png`), fullPage: true });
      await page.close();
      console.log(`${family}: ${cells.length} layouts -> ${join(OUT, `contact-${family}.png`)}`);
    }
  } finally {
    await closeBrowser(browser);
  }
}

void main();
