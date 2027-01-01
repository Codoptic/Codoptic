// @vitest-environment node
/**
 * Real designs, not fixtures: the five samples and the six home examples must lose nothing, and draw the same before and after
 * (V11 round six, point 6). Their own colour tokens are passed as a stylesheet, as the copy does.
 */
import { describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { SAMPLES } from '@/lib/codesign/samples';
import { HOME_EXAMPLES, buildHomeExample } from '@/lib/codesign/homeExamples';
import { STARTING_LOOKS } from '@/lib/codesign/agent/guidance';
import { buildSnapshot, type ShareSnapshot } from '@/lib/share/snapshot';
import { buildDocument, removeHiddenText } from '@/lib/share/hiddenText';

const tokensCss = (look: string) => {
  const found = STARTING_LOOKS.find((l) => l.name === look);
  return found ? `:root{${Object.entries(found.tokens).map(([k, v]) => `--${k}:${v}`).join(';')}}` : '';
};

function snapshotOf(boards: ShareSnapshot['boards'], css: string): ShareSnapshot {
  return { format: 1, title: 'Real', revision: 1, createdAt: 0, css, boards, states: [] };
}

/** One copy per sample, with its own look's tokens (a copy has one stylesheet). */
const sampleSnaps = SAMPLES.map((s, si) =>
  snapshotOf(
    s.boards.map((b, bi) => ({ id: `s${si}b${bi}`, name: `${s.title} ${b.name}`, kind: b.kind, w: b.w, h: b.h, html: b.html, play: {} })),
    tokensCss(s.look),
  ),
);
const homeSnaps = HOME_EXAMPLES.map((example) => {
  const design = buildHomeExample(example);
  return buildSnapshot(design, design.boards.map((b) => b.id), () => null, 0, '');
});

async function browserAvailable(): Promise<boolean> {
  try {
    const b = await chromium.launch({ headless: true });
    await b.close();
    return true;
  } catch {
    return false;
  }
}
const HAS_BROWSER = await browserAvailable();

describe.skipIf(!HAS_BROWSER)('real designs lose nothing', () => {
  const cases: Array<[string, ShareSnapshot]> = [
    ...sampleSnaps.map((s, i): [string, ShareSnapshot] => [`sample ${i + 1}`, s]),
    ...homeSnaps.map((s, i): [string, ShareSnapshot] => [`home example ${i + 1}`, s]),
  ];

  it.each(cases)('%s: nothing taken out, and each board draws the same before and after', async (_name, snap) => {
    const checked = await removeHiddenText(snap);
    expect(checked.removed, JSON.stringify(checked.removedTexts.slice(0, 3))).toBe(0);
    expect(checked.notChecked).toEqual([]);
    const browser = await chromium.launch({ headless: true });
    try {
      for (const [index, board] of snap.boards.entries()) {
        const after = checked.snapshot.boards[index]!;
        const shot = async (b: ShareSnapshot['boards'][number]) => {
          const page = await browser.newPage({ viewport: { width: Math.round(b.w), height: Math.round(b.h) } });
          try {
            await page.setContent(buildDocument(b, [], snap.css), { waitUntil: 'load' });
            return await page.screenshot();
          } finally {
            await page.close();
          }
        };
        expect(Buffer.compare(await shot(board), await shot(after)), board.name).toBe(0);
      }
    } finally {
      await browser.close();
    }
  }, 300_000);
});
