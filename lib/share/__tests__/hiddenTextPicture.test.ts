// @vitest-environment node
/**
 * The picture decides hidden text (V11 private link, round six). The rules only say "surely visible"; a doubted text is drawn
 * with and without itself, and kept only when a few pixels change. Each case here is a text a visitor can see (kept) or cannot
 * (removed), with the board drawn in Chromium. Without Chromium the browser cases are skipped and the run says so.
 */
import { describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { removeHiddenText, type HiddenTextCheck } from '@/lib/share/hiddenText';
import type { PlayEntry, ShareSnapshot } from '@/lib/share/snapshot';

const W = 400;
const H = 300;

function snap(html: string, opts: { w?: number; h?: number; play?: Record<string, PlayEntry>; states?: ShareSnapshot['states']; name?: string } = {}): ShareSnapshot {
  return {
    format: 1,
    title: 'Check',
    revision: 1,
    createdAt: 0,
    css: '',
    boards: [{ id: 'b1', name: opts.name ?? 'Board', kind: 'screen', w: opts.w ?? W, h: opts.h ?? H, html, play: opts.play ?? {} }],
    states: opts.states ?? [],
  };
}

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
if (!HAS_BROWSER) console.warn('hiddenTextPicture: no Chromium here, the browser tests are skipped');

/** Texts a visitor can see: the rules doubt them, the picture keeps them. */
const VISIBLE: Array<[string, string]> = [
  ['gradient heading (background-clip text)', '<h1 style="background:linear-gradient(90deg,#f00,#00f);-webkit-background-clip:text;background-clip:text;color:transparent">VIS_GRAD</h1>'],
  ['gradient with a fill colour', '<h1 style="background:linear-gradient(90deg,#f00,#00f);-webkit-background-clip:text;-webkit-text-fill-color:transparent">VIS_GRADFILL</h1>'],
  ['outlined text', '<h1 style="color:transparent;-webkit-text-stroke:2px #000;font-size:60px">VIS_OUTLINE</h1>'],
  ['scrolling list, lower row (scrolled to)', '<div style="height:100px;overflow:auto"><div style="height:300px">top</div><p>VIS_SCROLL</p></div>'],
  ['sideways scroller', '<div style="width:200px;overflow-x:auto;white-space:nowrap"><span style="display:inline-block;width:500px">a</span><span>VIS_SIDE</span></div>'],
  ['white text on a picture (dark box before it)', '<div style="position:relative;width:300px;height:100px"><div style="position:absolute;inset:0;background:#222"></div><p style="position:relative;color:#fff">VIS_PIC</p></div>'],
  ['white text, dark box drawn as a sibling behind', '<div style="position:absolute;left:0;top:0;width:300px;height:100px;background:#123"></div><p style="position:absolute;left:10px;top:10px;color:#fff">VIS_SIB</p>'],
  ['white text on an SVG shape', '<svg width="300" height="100" style="position:absolute;left:0;top:0"><rect width="300" height="100" fill="#123"/></svg><p style="position:absolute;left:10px;top:10px;color:#fff">VIS_SVG</p>'],
  ['text under a see-through sheet', '<p>VIS_SHEET</p><div style="position:absolute;inset:0;background:rgba(0,0,0,.4)"></div>'],
  ['text inside an SVG', '<svg width="300" height="100"><text x="10" y="40" fill="#111">VIS_SVGTEXT</text></svg>'],
  ['small print at 6px', '<p style="font-size:6px">VIS_SMALL</p>'],
  ['pointer-events none badge', '<div style="position:relative;width:200px;height:60px;background:#fff"><span style="pointer-events:none;position:absolute">VIS_BADGE</span></div>'],
  ['text below the frame, the frame scrolls down', '<div style="height:900px">a</div><p>VIS_BELOW</p>'],
];

/** Texts no visitor can see although the rules may not say so: removed. */
const UNSEEN: Array<[string, string]> = [
  ['one level darker than the background (#fefefe on #fff)', '<p style="color:#fefefe;background:#fff">UNS_ONE</p>'],
  ['one level off the background colour', '<div style="background:#f5f5f5"><p style="color:#f4f4f4">UNS_LEVEL</p></div>'],
  ['the same colour as a gradient behind it', '<div style="background:linear-gradient(#f00,#f00);padding:10px"><p style="color:#f00">UNS_GRAD</p></div>'],
  ['under a picture (opaque box above it)', '<div style="position:relative;width:200px;height:60px"><p style="position:absolute;left:0;top:0">UNS_COVER</p><div style="position:absolute;left:0;top:0;width:200px;height:60px;background:#000"></div></div>'],
  ['clipped lower row, not scrolled (overflow hidden)', '<div style="height:100px;overflow:hidden"><div style="height:300px">top</div><p>UNS_CLIP</p></div>'],
  ['under 4 px, never on show', '<p style="font-size:3px;color:#000">UNS_TINY</p>'],
  ['beyond the frame sideways (the frame scrolls down only)', '<div style="position:absolute;left:900px;top:10px;width:100px;height:20px">UNS_SIDE</div>'],
  ['display none', '<div style="display:none"><span>UNS_NONE</span></div>'],
];

describe.skipIf(!HAS_BROWSER)('the picture decides: visible texts stay, unseen texts go', () => {
  it.each(VISIBLE)('keeps %s', async (_name, html) => {
    const word = /VIS_[A-Z]+/.exec(html)![0];
    const { snapshot } = await removeHiddenText(snap(html));
    expect(snapshot.boards[0]!.html).toContain(word);
  }, 120_000);

  it.each(UNSEEN)('takes out %s', async (_name, html) => {
    const word = /UNS_[A-Z]+/.exec(html)![0];
    const { snapshot } = await removeHiddenText(snap(html));
    expect(snapshot.boards[0]!.html).not.toContain(word);
  }, 120_000);
});

describe.skipIf(!HAS_BROWSER)('select, option and textarea stay, and the options not on show are listed', () => {
  it('keeps the words of an option and of a textarea, and lists the option that is not on show', async () => {
    const result: HiddenTextCheck = await removeHiddenText(snap('<select><option>One</option><option>FORM_OPTION</option></select><textarea>FORM_AREA</textarea>'));
    const html = result.snapshot.boards[0]!.html;
    expect(html).toContain('FORM_OPTION');
    expect(html).toContain('FORM_AREA');
    expect(result.notOnShow.map((t) => t.text)).toContain('FORM_OPTION');
    expect(result.notOnShow.map((t) => t.text)).not.toContain('FORM_AREA');
  }, 120_000);
});

describe.skipIf(!HAS_BROWSER)('two conditions at once', () => {
  it('keeps a text shown only when two states are both set, each set by its own press', async () => {
    const html = '<button data-cid="k1">One</button><button data-cid="k2">Two</button><div data-cid="e1"><div data-cid="e2">PAIR_BOTH</div></div>';
    const play: Record<string, PlayEntry> = {
      k1: { interactions: [{ on: 'press', do: 'set', state: 's1', value: 'a' }] },
      k2: { interactions: [{ on: 'press', do: 'set', state: 's2', value: 'b' }] },
      e1: { when: { state: 's1', is: 'a' } },
      e2: { when: { state: 's2', is: 'b' } },
    };
    const states = [{ id: 's1', start: 'x' }, { id: 's2', start: 'y' }];
    const { snapshot } = await removeHiddenText(snap(html, { play, states }));
    expect(snapshot.boards[0]!.html).toContain('PAIR_BOTH');
  }, 120_000);

  it('takes out a text whose state no press sets, as a visitor never sees it', async () => {
    const html = '<p data-cid="tG">GATED_OFF</p>';
    const play: Record<string, PlayEntry> = { tG: { when: { state: 's9', is: 'z' } } };
    const { snapshot, removedTexts } = await removeHiddenText(snap(html, { play, states: [{ id: 's9', start: 'x' }] }));
    expect(snapshot.boards[0]!.html).not.toContain('GATED_OFF');
    expect(removedTexts.map((t) => t.text)).toContain('GATED_OFF');
  }, 120_000);

  it('keeps a text that two clicks show, and takes out one that no click or state can show', async () => {
    const html = '<button data-cid="bA">First</button><button data-cid="bB">Second</button>' +
      '<p data-cid="tC">AFTER_TWO_CLICKS</p><p data-cid="tD">NEVER_REACHED</p>';
    const play: Record<string, PlayEntry> = {
      bA: { interactions: [{ on: 'press', do: 'set', state: 's1', value: 'a' }] },
      bB: { when: { state: 's1', is: 'a' }, interactions: [{ on: 'press', do: 'set', state: 's2', value: 'b' }] },
      tC: { when: { state: 's2', is: 'b' } },
      tD: { when: { state: 's3', is: 'z' } },
    };
    const states = [{ id: 's1', start: 'x' }, { id: 's2', start: 'y' }, { id: 's3', start: 'x' }];
    const { snapshot } = await removeHiddenText(snap(html, { play, states }));
    expect(snapshot.boards[0]!.html).toContain('AFTER_TWO_CLICKS');
    expect(snapshot.boards[0]!.html).not.toContain('NEVER_REACHED');
  }, 120_000);

  it('keeps and lists an unseen text of a board with more combinations than the limit', async () => {
    const elements: Record<string, PlayEntry> = {};
    const states: ShareSnapshot['states'] = [];
    let html = '<p>BUSY</p><div style="display:none"><span>UNCHECKED_TEXT</span></div>';
    for (let i = 0; i < 8; i += 1) {
      states.push({ id: `s${i}`, start: 'x' });
      html += `<button data-cid="b${i}">Button ${i}</button>`;
      elements[`b${i}`] = { interactions: [{ on: 'press', do: 'set', state: `s${i}`, value: 'a' }, { on: 'press', do: 'set', state: `s${i}`, value: 'b' }] };
    }
    const result = await removeHiddenText(snap(html, { play: elements, states }));
    expect(result.snapshot.boards[0]!.html).toContain('UNCHECKED_TEXT');
    expect(result.notChecked.map((t) => t.text)).toContain('UNCHECKED_TEXT');
  }, 170_000);
});

describe.skipIf(!HAS_BROWSER)('the owner sees what was left out', () => {
  it('lists each removed text with its board and the start of its words, and keeps it when it is kept by its key', async () => {
    const html = '<p>VISIBLE_KEEP_TEST</p><div style="display:none"><span>LISTED_AND_KEPT_TEXT_WITH_A_VERY_LONG_TAIL_BEYOND_SIXTY_CHARACTERS_OF_WORDS</span></div>';
    const first = await removeHiddenText(snap(html, { name: 'Spring menu' }));
    expect(first.snapshot.boards[0]!.html).not.toContain('LISTED_AND_KEPT');
    expect(first.removedTexts).toHaveLength(1);
    const listed = first.removedTexts[0]!;
    expect(listed.boardName).toBe('Spring menu');
    expect(listed.boardId).toBe('b1');
    expect(listed.text.length).toBeLessThanOrEqual(60);
    expect(listed.text.startsWith('LISTED_AND_KEPT')).toBe(true);

    const again = await removeHiddenText(snap(html, { name: 'Spring menu' }), { keep: [listed.key] });
    expect(again.snapshot.boards[0]!.html).toContain('LISTED_AND_KEPT');
    expect(again.removed).toBe(0);
  }, 170_000);
});
