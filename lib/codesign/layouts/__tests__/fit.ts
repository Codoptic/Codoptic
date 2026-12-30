/**
 * Fit check at the widest font fallback. Every layout is filled at its limit and over-limit text with the display face
 * set to Arial Black and the body face set to Verdana, the widest common fallbacks. Each draw measures the board: text that
 * overflows steps the type down (fillLayoutMeasured), and whatever still overflows, overlaps, sits outside or is covered
 * fails the run. Font-availability notes are ignored here because the fallback is the point.
 * Usage: CODOPTIC_STATE_DIR=<temp> ./node_modules/.bin/tsx lib/codesign/layouts/__tests__/fit.ts
 */
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design, Finding } from '../../types';
import type { FillOk } from '../types';
import { LAYOUTS } from '../catalogue';
import { fillLayoutMeasured } from '../fill';
import { themeById } from '../themes';
import { sampleContent } from './samples';

const WIDEST = { 'font-display': '"Arial Black", sans-serif', 'font-sans': 'Verdana, sans-serif' };
const FAILING = /overflow|overlap|outside|covered/;

async function main(): Promise<void> {
  const browser = await openBrowser();
  const failures: string[] = [];
  let drawn = 0;
  let stepped = 0;
  try {
    for (const layout of LAYOUTS) {
      for (const variant of ['limit', 'over2'] as const) {
        const size = layout.defaultSize;
        const theme = themeById(layout.family === 'phone' ? 'paper-mono' : 'harbour-cool')!;
        let last: Finding[] = [];
        const drawWidest = async (filled: FillOk): Promise<Finding[]> => {
          const tokens = filled.tokens.map((t) => (t.name in WIDEST ? { ...t, value: WIDEST[t.name as keyof typeof WIDEST] } : { ...t }));
          const board: Board = { id: 'board', name: layout.id, page: 'page-1', kind: filled.kind, x: 0, y: 0, w: filled.w, h: filled.h, root: filled.root, fluid: filled.fluid };
          const design: Design = { ...newDesign('fit', `${layout.id}-${variant}`, 'empty', 0), boards: [board], tokens };
          const result = await drawBoard(design, 'board', { browser, picture: false, assets: {} });
          drawn += 1;
          return checkDesign({ design, measured: [result.boxes], covers: { board: result.covers } }).filter((f) => FAILING.test(`${f.level} ${f.rule}`));
        };
        const fill = await fillLayoutMeasured(layout.id, { theme: theme.id, size, content: sampleContent(layout, variant, true, false) }, async (filled) => {
          const findings = await drawWidest(filled);
          last = findings;
          return findings
            .filter((f) => f.rule === 'overflow' && f.element)
            .map((f) => {
              const m = /needs? ([\d.]+) px and the box is ([\d.]+) px/.exec(f.text);
              return { id: f.element!, need: m ? Number(m[1]) : 1, room: m ? Number(m[2]) : 0 };
            });
        });
        if (!fill.ok) {
          failures.push(`${layout.id} ${variant}: ${fill.errors.join('; ')}`);
          for (const f of last) failures.push(`  measured: ${f.rule} ${f.element ?? ''}: ${f.text}`);
          continue;
        }
        if (Object.values(fill.steps).some((s) => s > 0)) stepped += 1;
        for (const f of last) failures.push(`${layout.id} ${variant}: ${f.rule}: ${f.text}`);
      }
    }
  } finally {
    await closeBrowser(browser);
  }
  console.log(`fit: ${drawn} draws at the widest fallback, ${stepped} boards stepped down to fit, ${failures.length} failures`);
  for (const f of failures) console.log(f);
  if (failures.length) process.exitCode = 1;
}

void main();
