/**
 * Designed slide compositions: each one is a different layout at a glance (a colour edge, a picture band, uneven cards,
 * a dark metric, a chart with a sentence, steps with icons, a split, a quote with initials, numbered rows, a closing action).
 * They use the drawing parts (icons, sparklines) and the theme's colour tokens only. Every optional region closes
 * up when its words are missing, through group().
 */
import { el, colour, group, px, stack, token, words as roleWords } from '../build';
import type { BuildCtx, ChartData, Layout } from '../types';
import { icon, sparkline } from '../parts';
import { fitSize } from '../parts-posters';
import { bar, body, defineLayout, root } from './common';
import { BODY_LINE, bodyHeight, bodySize, charEm, DISPLAY_PAD, displayHeight, displaySize, figureSize, linesOf, TALL_LINE } from './slide-fit';
import type { DesignElement } from '../../types';

const sizes = ['slide'] as const;
const M = 64;
/** Room kept free under each measured stack, so a line that wraps once more than estimated still stays on the slide. */
const SLACK = 16;
/** The gap between the kicker, title and grid of a wall of facts, and the padding inside each fact tile. */
const WALL_GAP = 40;
const TILE_PAD = 20;

/** A container that closes up when all of its children are missing. */
function region(id: string, style: Record<string, string>, children: Array<DesignElement | undefined | false | null>): DesignElement | undefined {
  return group(id, style, children);
}

/** Words set by hand, in a theme font and colour, for the few places a role size is not enough. */
function words(id: string, face: 'font-sans' | 'font-display', size: number, colourName: string, text: string, extra: Record<string, string> = {}): DesignElement {
  return el(id, 'p', { 'font-family': token(face), 'font-size': px(size), color: colour(colourName), margin: '0', 'line-height': '1.35', ...extra }, [{ text }]);
}

/** The same element with its text colour set, for words that sit on a coloured half. */
function inColour(e: DesignElement | undefined, colourValue: string): DesignElement | undefined {
  return e ? { ...e, style: { ...e.style, color: colourValue } } : undefined;
}

/** The gap under a title, between two columns, and between list rows; the padding of a row and of a figure's tile; a row's mark. */
const TITLE_GAP = 36;
const COLUMN_GAP = 56;
const ROW_GAP = 12;
const ROW_PAD = 24;
const FACT_PAD = 32;
const MARK = 12;
/** The gap between a figure and the label beside it. */
const LABEL_GAP = 24;
/** The smallest type on a slide: 16 px of a 1280 px slide is 12 points in the PowerPoint file. */
const MIN_PX = 16;

/** The height left under the title (and the label above it) for the rest of a slide. */
function roomUnderTitle(c: BuildCtx, w: number): number {
  const titleH = displayHeight(String(c.content.title ?? ''), c.scale.title.size, w);
  const kickerH = c.has('kicker') ? c.scale.label.size * 1.35 + 8 : 0;
  return c.size.h - 2 * c.size.margin - titleH - kickerH - TITLE_GAP - SLACK;
}

/** The title with its label above it. */
function titleBlock(c: BuildCtx): DesignElement | undefined {
  return region('head', { display: 'flex', 'flex-direction': 'column', gap: px(8), 'flex-shrink': '0' }, [c.text('kicker', 'label', { colour: colour('accent') }), c.text('title', 'title')]);
}

/** The first of a run of smaller and smaller tries whose height fits; the smallest when none does. */
function stepDown<T extends { height: number }>(make: (k: number) => T, room: number): T {
  for (let k = 1; k > 0.3; k -= 0.04) {
    const out = make(k);
    if (out.height <= room) return out;
  }
  return make(0.3);
}

/** The height of a large figure as drawn: its line, and the padding a display face has above and below. */
const FIGURE_LINE = 1.15 + DISPLAY_PAD;

/** The height of words in the theme's body face, counted with that face's own width. */
function wordsHeight(c: BuildCtx, text: string, size: number, w: number): number {
  return text.split('\n').reduce((sum, part) => sum + linesOf(part, size, w, charEm(c.theme.fonts.body)), 0) * size * BODY_LINE;
}

/** A large figure in the accent colour with its label under it, or beside it, at the sizes given. */
function figureBlock(c: BuildCtx, id: string, f: { value: string; label: string }, value: number, labelSize: number, beside = false): DesignElement | undefined {
  return region(id, beside ? { display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: px(LABEL_GAP) } : { display: 'flex', 'flex-direction': 'column', gap: px(8) }, [
    roleWords(`${id}-value`, 'figure', f.value, c.theme, c.scale, 0, { colour: colour('accent'), extra: { 'font-size': px(Math.floor(value)), 'line-height': '1.15', 'white-space': 'nowrap', 'flex-shrink': '0' } }),
    roleWords(`${id}-label`, 'body', f.label, c.theme, c.scale, 0, { colour: colour('muted'), extra: { 'font-size': px(labelSize) } }),
  ]);
}

export const SLIDE_DESIGNED_LAYOUTS: Layout[] = [
  defineLayout({
    id: 'slide-colour-edge', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'split',
    purpose: 'Opening or section slide: a block of colour covers the left two fifths, with the title beside it.',
    avoidWhen: 'The title is longer than 32 characters, or the slide has a table or chart to show.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label on the colour, such as the event or team.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 32 characters. It sits beside the colour block.', max: 32 },
      { kind: 'text', name: 'lead', required: false, hint: 'One line under the title, up to 120 characters.', max: 120 },
      { kind: 'text', name: 'meta', required: false, hint: 'Date, presenter or place, in a few words.', max: 60 },
    ],
    build(c) {
      // The colour block is always drawn, even with no words on it. The title sits beside it, never across its edge, so no
      // paper patch can cover the panel.
      const fieldWords = [
        c.text('kicker', 'label', { colour: colour('on-accent') }),
        c.text('meta', 'small', { colour: colour('on-accent') }),
      ].filter((k): k is DesignElement => Boolean(k));
      const field = el('field', 'div', { flex: '0 0 40%', background: colour('accent'), display: fieldWords.length ? 'flex' : 'block', 'flex-direction': 'column', 'justify-content': 'space-between', padding: px(M), 'box-sizing': 'border-box' }, fieldWords);
      const text = region('text', { flex: '1 1 0', display: 'flex', 'flex-direction': 'column', 'justify-content': 'center', 'min-width': '0', padding: px(M), 'box-sizing': 'border-box', gap: px(28) }, [
        // The title sits wholly in the text column beside the block, never over its edge.
        c.text('title', 'title', { extra: { 'align-self': 'flex-start' } }),
        c.text('lead', 'lead', { colour: colour('muted') }),
      ]);
      return root(c, [region('split', { display: 'flex', 'flex-direction': 'row', flex: '1 1 auto', 'min-height': '0' }, [field, text])], { pad: 0, gap: 0, justify: 'flex-start' });
    },
  }),

  defineLayout({
    id: 'slide-giant-word', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'paper',
    purpose: 'One word or number set very large across the board, with a small caption under it.',
    avoidWhen: 'The word is longer than 7 characters, or the audience needs the word to be read as a full sentence.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label above the word.', max: 32 },
      { kind: 'text', name: 'word', required: true, hint: 'One word or a short number, up to 7 characters. It is set very large.', max: 7 },
      { kind: 'text', name: 'caption', required: false, hint: 'A small caption under the word, up to 80 characters.', max: 80 },
    ],
    build(c) {
      // The word is as large as the width allows (at most 0.61 em a letter), or the free height, whichever is smaller. It sits
      // at the optical centre of the free height, so a short word fills the slide rather than hanging from the top.
      const word = String(c.content.word ?? '');
      const byWidth = Math.floor((c.size.w - 2 * M) / (Math.max(1, word.length) * 0.61));
      // Drawn letters take up to 1.46 em of height in the tallest face, and the caption, the kicker and their gaps about 140 px.
      const byHeight = Math.floor((c.size.h - 2 * M - 140) / 1.46);
      const size = Math.max(120, Math.min(480, byWidth, byHeight));
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        region('word-block', { flex: '1 1 auto', display: 'flex', 'flex-direction': 'column', 'justify-content': 'center', 'align-items': 'center', 'min-height': '0' }, [
          c.text('word', 'hero', { extra: { 'font-size': px(size), 'line-height': '1.12', 'white-space': 'nowrap' } }),
        ]),
        region('foot', { display: 'flex', 'justify-content': 'flex-end' }, [c.text('caption', 'small', { colour: colour('muted'), align: 'right' })]),
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'slide-picture-band', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'picture',
    purpose: 'A full picture across the whole slide with the words on a calm band along the foot.',
    avoidWhen: 'There is no picture to show, or the words run past two lines.',
    slots: [
      { kind: 'picture', name: 'picture', required: false, hint: 'The full-width picture. Give it alt text. Without one, the title sits on a field of colour.' },
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label on the band.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The title on the band, up to 60 characters.', max: 60 },
      { kind: 'text', name: 'lead', required: false, hint: 'One line on the band, up to 120 characters.', max: 120 },
    ],
    build(c) {
      const picture = c.picture('picture', { id: 'picture', position: 'center 40%' });
      if (!picture) {
        // With no picture the title takes its place on a field of colour, so the top of the slide is never an empty pattern.
        const on = colour('on-accent');
        return root(c, [
          region('field', { flex: '1 1 0', 'min-height': '0', background: colour('accent'), padding: px(M), 'box-sizing': 'border-box', display: 'flex', 'flex-direction': 'column', 'justify-content': c.has('kicker') ? 'space-between' : 'center', gap: px(28) }, [
            c.text('kicker', 'label', { colour: on }),
            c.text('title', 'title', { colour: on }),
          ]),
          c.has('lead') && region('band', { background: colour('surface'), padding: `${px(M * 0.6)} ${px(M)}`, 'box-sizing': 'border-box' }, [c.text('lead', 'lead')]),
        ], { pad: 0, gap: 0, justify: 'flex-start' });
      }
      const band = region('band', { background: colour('surface'), padding: `${px(M * 0.6)} ${px(M)}`, 'box-sizing': 'border-box', display: 'flex', 'flex-direction': 'column', gap: px(12) }, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading'),
        c.text('lead', 'lead', { colour: colour('muted') }),
      ]);
      return root(c, [
        region('pic', { flex: '1 1 0', 'min-height': '0', display: 'flex' }, [picture]),
        band,
      ], { pad: 0, gap: 0, justify: 'flex-start' });
    },
  }),

  defineLayout({
    id: 'slide-card-grid', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'Four or five cards in an uneven grid: one large, two small and one tall, each with its own words or picture.',
    avoidWhen: 'The cards would hold more than about 30 words each, or the slide is a single idea.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The slide title, up to 50 characters.', max: 50 },
      { kind: 'text', name: 'large', required: true, hint: 'The large card: a sentence up to 120 characters.', max: 120 },
      { kind: 'text', name: 'small_a', required: false, hint: 'A small card: a short line, up to 50 characters.', max: 50 },
      { kind: 'text', name: 'small_b', required: false, hint: 'A second small card, up to 50 characters.', max: 50 },
      { kind: 'picture', name: 'tall', required: false, hint: 'The tall card: a picture. Give it alt text.' },
    ],
    build(c) {
      // The grid follows the cards that are there: one card takes the whole area, two split it, three fill it with the
      // large card across the top; four are the uneven grid. A missing card never leaves an empty cell.
      const names = (['large', 'small_a', 'small_b', 'tall'] as const).filter((n) => c.has(n));
      const n = names.length;
      const pad = px(M * 0.5);
      // A card grows to its words and takes the free height: its row is at least its content, so no words are cut off.
      const card = (id: string, children: Array<DesignElement | undefined | false | null>, place: Record<string, string>, justify = 'space-between') =>
        region(id, { background: colour('surface'), 'border-radius': px(c.theme.radius.lg), padding: pad, 'box-sizing': 'border-box', display: 'flex', 'flex-direction': 'column', 'justify-content': justify, ...place }, children);
      const at = (column: string, row = '1'): Record<string, string> => ({ 'grid-column': column, 'grid-row': row });
      // Where each present card sits, by how many there are.
      const places: Record<string, Record<string, string>> = n === 1
        ? { [names[0]!]: at('1', '1') }
        : n === 2
          ? { [names[0]!]: at('1', '1'), [names[1]!]: at('2', '1') }
          : n === 3
            ? { [names[0]!]: at('1 / span 2', '1'), [names[1]!]: at('3', '1'), [names[2]!]: at('1 / span 3', '2') }
            : { large: at('1 / span 2', '1'), small_a: at('3', '1'), small_b: at('1', '2'), tall: at('2 / span 2', '2') };
      // The title takes its own height; the cards take the rest. Beside other cards the large card's words are sized to half the room.
      const gap = c.size.gutter;
      const gridW = c.size.w - 2 * M;
      // Beside other cards the title takes the heading role, so the cards keep the room their words need. The title may wrap to
      // two lines, so the cards are sized for that, never for the one-line case.
      const titleSize = n === 1 ? c.scale.title.size : c.scale.heading.size;
      const gridH = c.size.h - 2 * M - titleSize * 1.3 * 2 - 28;
      const largeRowH = n <= 2 ? gridH : (gridH - gap) / 2;
      const largeW = n === 1 ? gridW : n === 2 ? (gridW - gap) * (1.4 / 2.4) : (gridW - 2 * gap) * (2.4 / 3.4) + gap;
      const largeText = String(c.content.large ?? '');
      const pad2 = M; // the card's padding on both sides
      const largeSize = n === 1
        ? fitSize(largeText, largeW - pad2, gridH - pad2, c.scale.title.size, 1.44)
        : fitSize(largeText, largeW - pad2, largeRowH - pad2, c.scale.heading.size, 1.15);
      const cards: DesignElement[] = [];
      for (const name of names) {
        const place = places[name]!;
        if (name === 'large') cards.push(card('card-large', [c.text('large', n === 1 ? 'title' : 'heading', { extra: { 'font-size': px(largeSize), 'line-height': n === 1 ? '1.12' : '1.15' } })], place, n === 1 ? 'center' : 'space-between')!);
        if (name === 'small_a') cards.push(card('card-small-a', [c.text('small_a', 'body')], place)!);
        if (name === 'small_b') cards.push(card('card-small-b', [c.text('small_b', 'body')], place)!);
        if (name === 'tall') cards.push(region('tall', { ...place, 'min-height': '0', display: 'flex', 'border-radius': px(c.theme.radius.lg), overflow: 'hidden' }, [c.picture('tall', { id: 'tall-pic' })])!);
      }
      const columns = n === 1 ? 'minmax(0, 1fr)' : n === 2 ? 'minmax(0, 1.4fr) minmax(0, 1fr)' : 'minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr)';
      // Each row is as tall as its tallest card, and the grid's free height is shared between the rows, so no card is cut and none is left short.
      const rows = n <= 2 ? 'auto' : 'auto auto';
      const grid = region('grid', { display: 'grid', 'grid-template-columns': columns, 'grid-template-rows': rows, gap: px(c.size.gutter), flex: '1 1 auto', 'min-height': '0' }, cards);
      return root(c, [c.text('title', n === 1 ? 'title' : 'heading'), grid], { gap: 28 });
    },
  }),

  defineLayout({
    id: 'slide-dark-metric', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'ink',
    purpose: 'A dark slide with one bright number, what it means, and a sparkline of its trend.',
    avoidWhen: 'There are two numbers to compare, or the trend has fewer than three points.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the number.', max: 32 },
      { kind: 'figure', name: 'figure', numeric: true, required: true, hint: 'The number and its label, such as value "+38%" and label "repeat orders".', max: 8, labelMax: 40 },
      { kind: 'text', name: 'takeaway', required: false, hint: 'What the number means, up to 120 characters.', max: 120 },
      { kind: 'chart', name: 'trend', required: false, hint: 'Monthly values for the sparkline, three to twelve points.', points: [3, 12] },
    ],
    build(c) {
      const trend = c.content.trend as ChartData | undefined;
      const fig = c.has('figure') ? (c.content.figure as { value: string; label: string }) : undefined;
      const takeaway = c.has('takeaway');
      // With a takeaway, the figure sits beside what it means and the trend is a shorter line under both, so the figure keeps
      // most of the slide. Without one, the figure is the slide and the trend sits under it.
      const sparkH = takeaway ? 84 : 110;
      // The trend is drawn in the words' own colour on the ground: accent-3 read 1.5 to 2.5:1 on the dark grounds, the words always pass.
      const spark = trend ? sparkline('spark', trend.values, 1136, sparkH, { colourName: 'paper', weight: 6 }) : undefined;
      // A display figure carries 0.16 em above and below it, and a 1.15 line, so its height is budgeted at 1.47 em.
      const colW = takeaway ? (c.size.w - 2 * M) * 0.6 : c.size.w - 2 * M;
      const maxH = c.size.h * (takeaway ? 0.42 : trend ? 0.4 : 0.6);
      const vSize = fig ? fitSize(fig.value, colW, maxH, c.scale.figure.size, 1.47) : 0;
      const figureEls = fig ? [
        roleWords('figure-value', 'figure', fig.value, c.theme, c.scale, 0, { colour: colour('paper'), extra: { 'font-size': px(vSize), 'line-height': '1.15', 'flex-shrink': '0' } }),
        roleWords('figure-label', 'lead', fig.label, c.theme, c.scale, 0, { colour: colour('paper') }),
      ] : [];
      const kicker = c.text('kicker', 'label', { colour: colour('paper') });
      const trendEl = spark ? region('trend', { display: 'flex', 'flex-shrink': '0' }, [spark]) : undefined;
      if (takeaway) {
        const figureCol = region('figure-block', { flex: '1 1 0', display: 'flex', 'flex-direction': 'column', 'justify-content': 'center', gap: px(12), 'min-width': '0' }, figureEls);
        const note = region('note-block', { flex: '0 0 34%', display: 'flex', 'flex-direction': 'column', 'justify-content': 'flex-end', 'min-width': '0' }, [c.text('takeaway', 'body', { colour: colour('paper') })]);
        return root(c, [
          kicker,
          region('figure-row', { display: 'flex', 'flex-direction': 'row', gap: px(c.size.gutter * 1.5), 'align-items': 'center', flex: '1 1 auto', 'min-height': '0' }, [figureCol, note]),
          trendEl,
        ], { paper: 'ink', ink: 'paper', justify: 'space-between' });
      }
      return root(c, [
        kicker,
        body('figure-block', figureEls, { gap: px(28), 'justify-content': 'center' }),
        trendEl,
      ], { paper: 'ink', ink: 'paper', justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'slide-chart-hero', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'A chart that fills two thirds of the slide, with the takeaway as one sentence beside it.',
    avoidWhen: 'The chart has more than eight bars, or there is no single takeaway to say.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The chart title, up to 60 characters.', max: 60 },
      { kind: 'chart', name: 'chart', required: true, hint: 'The chart data: three to eight labelled values.', points: [3, 8] },
      { kind: 'text', name: 'takeaway', required: true, hint: 'One sentence that says what the chart shows, up to 130 characters.', max: 130 },
      { kind: 'text', name: 'source', required: false, hint: 'Where the figures come from.', max: 60 },
    ],
    build(c) {
      // The chart takes the height the kicker, the title and the gaps leave, up to 340 px; the takeaway steps down until it
      // fits beside the chart, so neither runs up over the title.
      const W = c.size.w - 2 * c.size.margin;
      const inner = c.size.h - 2 * c.size.margin;
      // The title keeps the title role, and steps down only until it takes at most two lines.
      const titleText = String(c.content.title ?? '');
      const titleSize = [c.scale.title.size, 72, 64, 56, 48].find((s) => linesOf(titleText, s, W) <= 2) ?? 48;
      const titleH = displayHeight(titleText, titleSize, W);
      const kickerH = c.has('kicker') ? c.scale.label.size * BODY_LINE : 0;
      const rowH = inner - SLACK - kickerH - titleH - 28 * ((c.has('kicker') ? 1 : 0) + 1);
      // A bar chart draws 52 px under its bars for the value and the label, and a line chart about 42 px, so the drawing is that much shorter.
      const under = (c.content.chart as ChartData | undefined)?.kind === 'line' ? 42 : 52;
      const chart = c.chart('chart', { id: 'chart', width: 720, height: Math.max(160, Math.floor(Math.min(340, rowH)) - under), colours: [colour('chart-1')] });
      const sideW = 360;
      const sourceH = c.has('source') ? bodyHeight(String(c.content.source ?? ''), c.scale.small.size, sideW) : 0;
      const sideGaps = c.has('source') ? 40 : 20;
      const takeawaySize = bodySize(String(c.content.takeaway ?? ''), sideW, rowH - SLACK - 64 - sideGaps - sourceH, c.scale.lead.size);
      const side = region('side', { flex: '0 0 360px', display: 'flex', 'flex-direction': 'column', 'justify-content': 'flex-end', gap: px(20) }, [
        bar('side-rule', '64px', c.theme.weight.heavy),
        c.text('takeaway', 'lead', { extra: { 'font-size': px(takeawaySize) } }),
        c.text('source', 'small', { colour: colour('muted') }),
      ]);
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'title', { extra: { 'font-size': px(titleSize) } }),
        region('figure-row', { display: 'flex', 'flex-direction': 'row', gap: px(56), flex: '1 1 auto', 'min-height': '0', 'align-items': 'flex-end' }, [
          region('chart-wrap', { flex: '2 1 0', display: 'flex', 'align-items': 'flex-end', 'min-width': '0' }, [chart]),
          side,
        ]),
      ], { gap: 28 });
    },
  }),

  defineLayout({
    id: 'slide-steps-icons', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'Three steps joined by one line, each with its own icon, a small number and one short sentence.',
    avoidWhen: 'There are more than four steps, or the steps have no order.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The slide title, up to 60 characters.', max: 60 },
      { kind: 'list', name: 'steps', required: true, hint: 'Three steps in order, one sentence each, up to 60 characters.', max: 60, items: [3, 3] },
    ],
    build(c) {
      const steps = (c.content.steps as string[] | undefined) ?? [];
      const icons = ['pin', 'calendar', 'check'];
      const n = Math.max(1, steps.length);
      const track = el('track', 'div', { 'grid-column': `1 / span ${n}`, 'grid-row': '1', height: px(3), background: colour('line'), 'align-self': 'center' });
      const cells: DesignElement[] = [track];
      steps.forEach((text, i) => {
        const badge = region(`step-${i}-badge`, { 'grid-column': String(i + 1), 'grid-row': '1', width: px(136), height: px(136), 'border-radius': '50%', background: colour('accent'), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'justify-self': 'start' }, [
          icon(`step-${i}-icon`, icons[i] ?? 'star', { size: 60, colourName: 'on-accent' }),
        ]);
        if (badge) cells.push(badge);
        cells.push(el(`step-${i}-text`, 'div', { 'grid-column': String(i + 1), 'grid-row': '2', display: 'flex', 'flex-direction': 'column', gap: px(12), 'padding-right': px(40), 'margin-top': px(36) }, [
          words(`step-${i}-no`, 'font-sans', c.scale.label.size, 'accent', `Step ${i + 1}`, { 'text-transform': 'uppercase', 'letter-spacing': '0.14em' }),
          words(`step-${i}-words`, 'font-sans', c.scale.lead.size, 'ink', text),
        ]));
      });
      const grid = el('steps', 'div', { display: 'grid', 'grid-template-columns': `repeat(${n}, minmax(0, 1fr))`, 'grid-template-rows': 'auto auto', 'column-gap': px(40) }, cells);
      return root(c, [c.text('title', 'title'), body('row', [grid])], { gap: 40 });
    },
  }),

  defineLayout({
    id: 'slide-before-after', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'split',
    purpose: 'A before and an after, split down the middle in two colours, each with a heading and a short list.',
    avoidWhen: 'There is no real change to show, or each side has more than four points.',
    slots: [
      { kind: 'text', name: 'before_label', required: true, hint: 'The label for the first side, such as "Before". Up to 20 characters.', max: 20 },
      { kind: 'text', name: 'before_head', required: false, hint: 'The first side in a few words, up to 50 characters.', max: 50 },
      { kind: 'list', name: 'before_items', required: true, hint: 'Two to four points for the first side, up to 60 characters each.', max: 60, items: [2, 4] },
      { kind: 'text', name: 'after_label', required: true, hint: 'The label for the second side, such as "After". Up to 20 characters.', max: 20 },
      { kind: 'text', name: 'after_head', required: false, hint: 'The second side in a few words, up to 50 characters.', max: 50 },
      { kind: 'list', name: 'after_items', required: true, hint: 'Two to four points for the second side, up to 60 characters each.', max: 60, items: [2, 4] },
    ],
    build(c) {
      // Both halves take the same sizes: the role's own, or smaller when a long heading and four points would run off the slide.
      const wide = c.size.w / 2 - 2 * M * 0.8;
      const linesAt = (text: string, size: number) => Math.max(1, Math.ceil((text.length * size * 0.54) / wide));
      const tall = (side: 'before' | 'after', f: number) => {
        const head = c.has(`${side}_head`) ? String(c.content[`${side}_head`]) : '';
        const items = (c.content[`${side}_items`] ?? []) as string[];
        const h = c.scale.heading.size * f;
        const l = c.scale.lead.size * f;
        return 2 * M + 50 + (head ? linesAt(head, h) * h * c.scale.heading.line + 28 : 0) + items.reduce((sum, item) => sum + linesAt(item, l) * l * c.scale.lead.line, 0) + 20 * (items.length - 1);
      };
      let fit = 1;
      while (fit > 0.68 && Math.max(tall('before', fit), tall('after', fit)) > c.size.h - 24) fit -= 0.04;
      const sized = (role: 'heading' | 'lead') => (fit < 1 ? { extra: { 'font-size': px(Math.round(c.scale[role].size * fit)) } } : {});
      const half = (id: string, label: DesignElement | undefined, head: DesignElement | undefined, items: DesignElement[], bg: string, fg: string) =>
        region(id, { flex: '1 1 0', background: colour(bg), padding: `${px(M)} ${px(M * 0.8)}`, 'box-sizing': 'border-box', display: 'flex', 'flex-direction': 'column', gap: px(28), 'min-width': '0' }, [
          inColour(label, colour(fg)),
          inColour(head, colour(fg)),
          group(`${id}-items`, { display: 'flex', 'flex-direction': 'column', 'justify-content': 'space-evenly', flex: '1 1 auto', gap: px(20) }, items.map((i) => inColour(i, colour(fg))).filter((k): k is DesignElement => Boolean(k))),
        ]);
      const before = half('before', c.text('before_label', 'label'), c.text('before_head', 'heading', sized('heading')), c.list('before_items', 'lead', sized('lead')), 'surface', 'ink');
      const after = half('after', c.text('after_label', 'label'), c.text('after_head', 'heading', sized('heading')), c.list('after_items', 'lead', sized('lead')), 'accent', 'on-accent');
      return root(c, [region('split', { display: 'flex', 'flex-direction': 'row', flex: '1 1 auto', 'min-height': '0' }, [before, after])], { pad: 0, gap: 0, justify: 'flex-start' });
    },
  }),

  defineLayout({
    id: 'slide-quote-initials', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'paper',
    purpose: 'A quote set very large, with a round badge of initials and the name of the person who said it.',
    avoidWhen: 'The quote is longer than 160 characters, or no name can be given.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label above the quote, up to 50 characters.', max: 50 },
      { kind: 'text', name: 'quote', required: true, hint: 'The quote, up to 160 characters.', max: 160 },
      { kind: 'text', name: 'initials', required: true, hint: 'Up to three letters, such as "MC".', max: 3 },
      { kind: 'text', name: 'name', required: true, hint: 'The person who said it, up to 40 characters.', max: 40 },
      { kind: 'text', name: 'role', required: false, hint: 'Their role or place, up to 60 characters.', max: 60 },
    ],
    build(c) {
      // The quote takes the height the badge and the name leave. Its size steps down until the quote fits that room.
      const W = c.size.w - 2 * c.size.margin;
      const inner = c.size.h - 2 * c.size.margin;
      const whoW = W - 176 - 36;
      const nameH = linesOf(String(c.content.name ?? ''), c.scale.heading.size, whoW) * c.scale.heading.size * BODY_LINE;
      const roleH = linesOf(String(c.content.role ?? ''), c.scale.lead.size, whoW) * c.scale.lead.size * BODY_LINE;
      const byH = Math.max(176, nameH + (c.has('role') ? 6 + roleH : 0));
      const kickerH = c.has('kicker') ? linesOf(String(c.content.kicker ?? ''), c.scale.heading.size, W) * c.scale.heading.size * BODY_LINE + 48 : 0;
      const quoteSize = displaySize(String(c.content.quote ?? ''), W, inner - byH - 48 - kickerH, c.scale.quote.size);
      const badge = region('badge', { width: px(176), height: px(176), 'border-radius': '50%', background: colour('accent'), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0' }, [
        // The initials span the whole badge, so the box in the file is the badge's width and the two letters never overlap.
        c.text('initials', 'title', { colour: colour('on-accent'), align: 'center', extra: { width: '100%', 'letter-spacing': '0' } }),
      ]);
      return root(c, [
        // The slide's own title, in the case the person wrote it.
        c.text('kicker', 'heading', { colour: colour('accent') }),
        region('quote-block', { display: 'flex', 'flex-direction': 'column', 'justify-content': 'center', flex: '1 1 auto', 'min-height': '0' }, [c.text('quote', 'quote', { extra: { 'font-size': px(quoteSize) } })]),
        region('by', { display: 'flex', 'flex-direction': 'row', gap: px(36), 'align-items': 'center' }, [
          badge,
          region('who', stack(6), [c.text('name', 'heading'), c.text('role', 'lead', { colour: colour('muted') })]),
        ]),
      ], { justify: 'space-between', gap: 48 });
    },
  }),

  defineLayout({
    id: 'slide-agenda-rows', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'An agenda as large numbered rows across the full width, alternate rows lightly tinted.',
    avoidWhen: 'There are more than six items, or the items need times and places in columns.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 40 characters.', max: 40 },
      { kind: 'text', name: 'title', required: true, hint: 'The agenda title, up to 40 characters.', max: 40 },
      { kind: 'list', name: 'items', required: true, hint: 'Three to six agenda items, up to 48 characters each.', max: 48, items: [3, 6] },
    ],
    build(c) {
      // The rows share the height the title leaves. The number and the item step down until one row fits its share.
      const items = (c.content.items as string[] | undefined) ?? [];
      const n = Math.max(1, items.length);
      const titleH = displayHeight(String(c.content.title ?? ''), c.scale.title.size, c.size.w - 2 * c.size.margin);
      const kickerH = c.has('kicker') ? c.scale.label.size * 1.35 + 8 : 0;
      const rowsH = c.size.h - 2 * c.size.margin - titleH - kickerH - 36;
      // A row has 8 px of padding above and below its words.
      const rowInner = rowsH / n - 16;
      const textW = c.size.w - 2 * c.size.margin - 80 - 88 - 40;
      const numberSize = Math.min(c.scale.heading.size, Math.floor(rowInner / 1.35));
      const itemSize = Math.min(c.scale.lead.size, ...items.map((t) => bodySize(t, textW, rowInner, c.scale.lead.size)));
      // The item words come from the library's list helper, so a long item steps down the type scale like every other slot.
      const texts = c.list('items', 'lead', { colour: colour('ink'), extra: { 'font-size': px(itemSize) } });
      const rows = texts.map((text, i) => el(`row-${i}`, 'div', { display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: px(40), padding: `${px(8)} ${px(40)}`, background: colour(i % 2 === 0 ? 'surface' : 'paper'), 'box-sizing': 'border-box', flex: '1 1 0', 'min-height': '0' }, [
        words(`row-${i}-no`, 'font-display', numberSize, 'accent', String(i + 1).padStart(2, '0'), { width: px(88), 'flex-shrink': '0' }),
        text,
      ]));
      return root(c, [titleBlock(c), region('rows', { display: 'flex', 'flex-direction': 'column', flex: '1 1 auto', 'min-height': '0' }, rows)], { gap: 36 });
    },
  }),

  defineLayout({
    id: 'slide-closing-action', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'accent',
    purpose: 'The closing slide: one large action on the accent colour, with the one way to act on it.',
    avoidWhen: 'There is more than one action, or the action needs a long explanation.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The ask, up to 40 characters, such as "Book a site visit".', max: 40 },
      { kind: 'text', name: 'action', required: true, hint: 'The one action, up to 30 characters, such as "Reply by Friday".', max: 30 },
      { kind: 'text', name: 'contact', required: false, hint: 'Where to act, such as an email or a place, up to 60 characters.', max: 60 },
    ],
    quiet: true,
    build(c) {
      return root(c, [
        c.text('title', 'title', { colour: colour('on-accent') }),
        region('action', { background: colour('ink'), 'border-radius': px(c.theme.radius.lg), padding: `${px(36)} ${px(56)}`, 'align-self': 'flex-start', 'box-sizing': 'border-box' }, [
          c.text('action', 'quote', { colour: colour('paper') }),
        ]),
        c.text('contact', 'small', { colour: colour('on-accent') }),
      ], { paper: 'accent', ink: 'on-accent', justify: 'space-between' });
    },
  }),
  defineLayout({
    id: 'slide-wall-facts', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'A wall of four to six facts: each a large figure with its label, in a grid that fills the board.',
    avoidWhen: 'There is one number to stress (use slide-dark-metric), or the facts need more than a short label each.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'What the facts add up to, up to 60 characters.', max: 60 },
      { kind: 'figure', name: 'facts', numeric: true, required: true, hint: 'Four to six facts: value is a figure such as 14 or $2.4m (up to 8 characters), label up to 40. Words are not a figure: use another layout.', max: 8, labelMax: 40, items: [4, 6] },
    ],
    build(c) {
      // Four facts take the heading role. Five or six share the same height in two rows, so each value takes the lead role and
      // stays inside its tile in every theme, rather than rising over the tile's edge.
      const facts = (c.content['facts'] as Array<{ value: string; label: string }> | undefined) ?? [];
      const many = facts.length >= 5;
      const n = facts.length;
      const columns = n === 4 ? 2 : 3;
      const rows = Math.ceil(n / columns);
      // The value of each fact is fitted to its tile, with the faces' real line (the tallest is 1.32 em), so a tall title or a
      // two-line label cannot push a value out of its tile. Four facts keep the heading size, which already fits.
      const W = c.size.w - 2 * c.size.margin;
      const titleH = linesOf(String(c.content['title'] ?? ''), c.scale.heading.size, W, charEm(c.theme.fonts.display)) * c.scale.heading.size * TALL_LINE + DISPLAY_PAD * c.scale.heading.size;
      const kickerH = c.has('kicker') ? bodyHeight(String(c.content['kicker']), c.scale.label.size, W) : 0;
      const wallH = c.size.h - 2 * c.size.margin - kickerH - titleH - 2 * WALL_GAP;
      const tile = { w: (W - c.size.gutter * (columns - 1)) / columns - 2 * TILE_PAD, h: (wallH - c.size.gutter * (rows - 1)) / rows - 2 * TILE_PAD };
      const fitted = many ? Math.min(...facts.map((f) => figureSize(f.value, f.label, c.scale.lead.size, tile, c.scale.small.size, 0.4 * c.scale.small.size))) : c.scale.lead.size;
      const cells = c.figures('facts', {
        role: many ? 'lead' : 'heading', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted'),
        ...(many && fitted < c.scale.lead.size ? { valueExtra: { 'font-size': px(fitted) } } : {}),
      });
      const tiles = cells.map((f, i) => region(`fact-${i}`, {
        background: colour('surface'), 'border-radius': px(c.theme.radius.lg), padding: px(TILE_PAD), 'box-sizing': 'border-box',
        display: 'flex', 'flex-direction': 'column', 'justify-content': 'flex-end', 'min-height': '0', 'min-width': '0',
        ...(n === 5 && i === 4 ? { 'grid-column': 'span 2' } : {}),
      }, [f])).filter((t): t is DesignElement => Boolean(t));
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading'),
        region('wall', { display: 'grid', 'grid-template-columns': `repeat(${columns}, minmax(0, 1fr))`, 'grid-auto-rows': 'minmax(0, 1fr)', gap: px(c.size.gutter), flex: '1 1 auto', 'min-height': '0' }, tiles),
      ], { gap: 40 });
    },
  }),

  defineLayout({
    id: 'slide-words-list', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'Words on the left, with one large figure when there is one, and a short list in rows on the right.',
    avoidWhen: 'There is only a list (use slide-agenda-rows), or the items are steps in order.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 40 characters.', max: 40 },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 40 characters.', max: 40 },
      { kind: 'figure', name: 'figure', numeric: true, required: false, hint: 'One figure and its label, such as value "40" and label "families waiting".', max: 8, labelMax: 40 },
      { kind: 'text', name: 'lead', required: true, hint: 'The words beside the list, up to 200 characters.', max: 200 },
      { kind: 'list', name: 'items', required: true, hint: 'Two to six items, up to 60 characters each.', max: 60, items: [2, 6] },
    ],
    build(c) {
      const W = c.size.w - 2 * c.size.margin;
      const H = roomUnderTitle(c, W);
      const leftW = Math.round((W - COLUMN_GAP) * 0.46);
      const rightW = W - COLUMN_GAP - leftW;
      const figure = c.has('figure') ? (c.content.figure as { value: string; label: string }) : undefined;
      const lead = String(c.content.lead ?? '');
      // The left column steps down as one until its figure, label and words fit the height the title leaves.
      const left = stepDown((k) => {
        // The label stands beside the figure, so the figure takes at most half the column.
        const value = figure ? Math.min(144 * k, (leftW * 0.5) / (figure.value.length * 0.62)) : 0;
        const size = Math.max(MIN_PX, 34 * k);
        const labelSize = Math.max(20, 28 * k);
        const labelW = figure ? leftW - LABEL_GAP - value * figure.value.length * 0.62 : leftW;
        const height = (figure ? Math.max(value * FIGURE_LINE, wordsHeight(c, figure.label, labelSize, labelW)) + 28 : 0) + wordsHeight(c, lead, size, leftW);
        return { value, size, labelSize, height };
      }, H);
      const items = (c.content.items as string[] | undefined) ?? [];
      const n = Math.max(1, items.length);
      const textW = rightW - 2 * ROW_PAD - MARK - 20;
      const right = stepDown((k) => {
        const size = Math.max(MIN_PX, 30 * k);
        // Every row is as tall as the tallest, so that one is what has to fit.
        return { size, height: n * (Math.max(...items.map((t) => wordsHeight(c, t, size, textW)), 0) + 20) + (n - 1) * ROW_GAP };
      }, H);
      const rows = c.list('items', 'body', { colour: colour('ink'), extra: { 'font-size': px(right.size), flex: '1 1 0', 'min-width': '0' } }).map((text, i) => el(`row-${i}`, 'div', {
        display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: px(20), padding: `${px(10)} ${px(ROW_PAD)}`, 'box-sizing': 'border-box',
        flex: '1 1 0', 'min-height': '0', background: colour('surface'), 'border-radius': px(c.theme.radius.md),
      }, [bar(`row-${i}-mark`, px(MARK), MARK), text]));
      return root(c, [
        titleBlock(c),
        region('columns', { display: 'flex', 'flex-direction': 'row', gap: px(COLUMN_GAP), flex: '1 1 auto', 'min-height': '0' }, [
          region('words', { flex: `0 0 ${px(leftW)}`, display: 'flex', 'flex-direction': 'column', 'justify-content': 'center', gap: px(28), 'min-width': '0' }, [
            figure ? figureBlock(c, 'figure', figure, left.value, left.labelSize, true) : undefined,
            c.text('lead', 'lead', { colour: colour('ink'), extra: { 'font-size': px(left.size) } }),
          ]),
          region('rows', { flex: '1 1 0', display: 'flex', 'flex-direction': 'column', gap: px(ROW_GAP), 'min-width': '0' }, rows),
        ]),
      ], { gap: TITLE_GAP });
    },
  }),

  defineLayout({
    id: 'slide-figures', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'paper',
    purpose: 'One to four large figures in a row under the title, with a sentence on what they mean.',
    avoidWhen: 'There are more than four figures (use slide-wall-facts), or the figures are a trend (use a chart).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 40 characters.', max: 40 },
      { kind: 'text', name: 'title', required: true, hint: 'What the figures add up to, up to 40 characters.', max: 40 },
      { kind: 'figure', name: 'facts', numeric: true, required: true, hint: 'One to four figures: value up to 8 characters, label up to 40.', max: 8, labelMax: 40, items: [1, 4] },
      { kind: 'text', name: 'lead', required: false, hint: 'What the figures mean, up to 200 characters.', max: 200 },
    ],
    build(c) {
      const facts = (c.content.facts as Array<{ value: string; label: string }> | undefined) ?? [];
      const n = Math.max(1, facts.length);
      const W = c.size.w - 2 * c.size.margin;
      const H = roomUnderTitle(c, W);
      const lead = c.has('lead') ? String(c.content.lead) : '';
      // One figure stands beside its words; two to four share a row above them.
      const beside = n === 1 && lead !== '';
      const tileW = (beside ? (W - COLUMN_GAP) * 0.46 : (W - c.size.gutter * (n - 1)) / n) - 2 * FACT_PAD;
      const leadW = beside ? (W - COLUMN_GAP) * 0.54 : W;
      const fit = stepDown((k) => {
        const size = Math.max(MIN_PX, (beside ? 34 : 30) * k);
        const labelSize = Math.max(MIN_PX, 26 * k);
        const value = Math.min(168 * k, ...facts.map((f) => tileW / (f.value.length * 0.62)));
        const tile = value * FIGURE_LINE + 8 + Math.max(...facts.map((f) => wordsHeight(c, f.label, labelSize, tileW)), 0) + 2 * FACT_PAD;
        const words_ = lead ? wordsHeight(c, lead, size, leadW) : 0;
        return { size, labelSize, value, height: beside ? Math.max(tile, words_) : tile + (lead ? 32 + words_ : 0) };
      }, H);
      const tiles = facts.map((f, i) => region(`fact-${i}`, {
        flex: '1 1 0', 'min-width': '0', background: colour('surface'), 'border-radius': px(c.theme.radius.lg), padding: px(FACT_PAD), 'box-sizing': 'border-box',
        display: 'flex', 'flex-direction': 'column', 'justify-content': 'center',
      }, [figureBlock(c, `facts-${i}`, f, fit.value, fit.labelSize)]));
      const wordsEl = c.text('lead', 'lead', { colour: colour('ink'), extra: { 'font-size': px(fit.size) } });
      const row = region('facts-row', { display: 'flex', 'flex-direction': 'row', gap: px(c.size.gutter), flex: beside ? `0 0 ${px(Math.round((W - COLUMN_GAP) * 0.46))}` : '1 1 auto', 'min-height': '0' }, tiles);
      return root(c, [
        titleBlock(c),
        beside
          ? region('columns', { display: 'flex', 'flex-direction': 'row', gap: px(COLUMN_GAP), flex: '1 1 auto', 'min-height': '0' }, [
            row, region('words', { flex: '1 1 0', display: 'flex', 'flex-direction': 'column', 'justify-content': 'center', 'min-width': '0' }, [wordsEl]),
          ])
          : region('stack', { display: 'flex', 'flex-direction': 'column', gap: px(32), flex: '1 1 auto', 'min-height': '0' }, [row, wordsEl]),
      ], { gap: TITLE_GAP });
    },
  }),
];
