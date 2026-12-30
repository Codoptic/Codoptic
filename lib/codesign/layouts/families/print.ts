/**
 * Print: A4 pages for reports, price lists and certificates. Pages are A4 portrait (794 by 1123) and the certificate
 * also runs landscape (1123 by 794). Inside pages carry a running title and a page number at the foot. Type sits on a
 * 7 px baseline grid (see the page scale in scale.ts), so a line of text always lands on the same rhythm.
 */
import { colour, el, group, px, stack, token, words } from '../build';
import type { Style } from '../build';
import { roleAt } from '../scale';
import type { DesignElement } from '../../types';
import type { BuildCtx, ChartData, TableData, TextOpts } from '../types';
import { bar, body, col, defineLayout, line, root, withStyle } from './common';

const G = 7;

/** Average glyph width of the page faces, in em. Used only to pick a type size that fits, never to lay out text. */
const GLYPH_EM = 0.55;

/** Whole numbers to two places, for SVG coordinates. */
const round = (n: number): number => Math.round(n * 100) / 100;

/** The largest size from the list at which the words fit the width in at most three lines. The last size is the floor. */
export function fitSize(text: string, width: number, sizes: number[], lines = 3): number {
  // A headline ties its last two words together, so that pair is one unbreakable unit for the fit.
  const parts = text.trim().split(/\s+/);
  const longest = Math.max(0, ...parts.map((w) => w.length), parts.length > 1 ? parts.slice(-2).join(' ').length : 0);
  return sizes.find((s) => Math.ceil((text.length * GLYPH_EM * s) / width) <= lines && longest * GLYPH_EM * s <= width) ?? sizes[sizes.length - 1]!;
}

/**
 * How many lines `text` sets at `size` in `width`: words are packed greedily and never broken, and each character counts as
 * `em` em. Used only to pick a size that fits, so it errs on the wide side.
 */
export function linesOf(text: string, width: number, size: number, em = GLYPH_EM): number {
  const words_ = text.trim().split(/\s+/).filter(Boolean);
  if (words_.length === 0) return 0;
  const per = Math.max(1, Math.floor(width / (size * em)));
  let lines = 1;
  let cur = 0;
  for (const word of words_) {
    const need = cur === 0 ? word.length : cur + 1 + word.length;
    if (need > per && cur > 0) {
      lines += 1;
      cur = word.length;
    } else cur = need;
  }
  return lines;
}

/**
 * The largest size from the list at which `text` sets in at most `maxLines` lines in `width`, and its lines take no more than
 * `maxH` at `lineHeight`. The last size is the floor. Used where a block must also fit the height the page leaves it.
 */
export function fitBox(text: string, width: number, sizes: number[], maxH: number, lineHeight: number, maxLines = Infinity, em = GLYPH_EM): number {
  return sizes.find((s) => {
    // The same count fitSize has always used: the characters, at `em` em each, over the width.
    const n = Math.ceil((text.length * em * s) / width);
    return n <= maxLines && n * s * lineHeight <= maxH;
  }) ?? sizes[sizes.length - 1]!;
}

/** Title sizes for the pages that carry little text: a short title is set large, a long one steps down to fit three lines. */
const DISPLAY_TITLE = [160, 144, 128, 112, 96, 80, 64, 56, 48, 44, 40, 36, 32, 28];

/** Text set at a given px size, the line height of its role kept. */
const sized = (s: number): TextOpts => ({ extra: { 'font-size': px(s) } });

/**
 * A print chart drawn in code: one column per value, its bar as tall as the value is to the largest, with the value above
 * and the label below. The bars are one SVG, so the chart reads as a picture that fills its space, and it takes the height
 * it is given or the room left on the page.
 */
function printBars(c: BuildCtx, name: string, height?: number, minH = 240): DesignElement | undefined {
  const data = c.content[name] as ChartData | undefined;
  if (!data) return undefined;
  const n = data.values.length;
  const max = Math.max(...data.values, 1);
  const slot = 100 / n;
  const bars = data.values.map((v, i) => {
    const h = (v / max) * 100;
    return el(`chart-bar-${i}`, 'rect', { fill: colour('chart-1') }, [], {
      x: String(round(i * slot + slot * 0.2)), y: String(round(100 - h)), width: String(round(slot * 0.6)), height: String(round(h)),
    });
  });
  const bank = (id: string, role: 'lead' | 'body', texts: string[], colourName: string, weight?: number) => group(id, {
    display: 'flex', 'flex-direction': 'row', gap: px(G), 'flex-shrink': '0',
  }, texts.map((t, i) => words(`${id}-${i}`, role, t, c.theme, c.scale, 0, { colour: colour(colourName), align: 'center', weight, extra: { flex: '1 1 0', 'min-width': '0' } })));
  const values = data.values.map((v) => `${v}${data.unit ? ` ${data.unit}` : ''}`);
  const chart = el('chart', 'div', {
    display: 'flex', 'flex-direction': 'column', gap: px(G), width: '100%', 'box-sizing': 'border-box',
    ...(height ? { height: px(height), flex: '0 0 auto' } : { flex: '1 1 0', 'min-height': px(minH) }),
  }, [
    bank('chart-values', 'lead', values, 'ink', 600),
    el('chart-bars', 'svg', { width: '100%', flex: '1 1 0', 'min-height': '0', display: 'block' }, bars, { viewBox: '0 0 100 100', preserveAspectRatio: 'none' }),
    group('chart-labels', { display: 'flex', 'flex-direction': 'row', gap: px(G), 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(G) }, data.labels.map((t, i) =>
      words(`chart-label-${i}`, 'body', t, c.theme, c.scale, 0, { colour: colour('ink'), align: 'center', extra: { flex: '1 1 0', 'min-width': '0' } }))),
  ].filter((k): k is DesignElement => Boolean(k)));
  return chart;
}

/**
 * Key figures with no chart beside them: each value is set as large as the width allows (up to 200 px for two figures, 160 px
 * for three), its label under it and a rule above it. The figures are the page's graphic, so they take the room, not filler.
 */
function bigFigures(c: BuildCtx): DesignElement[] {
  const items = (c.content.figures as Array<{ value: string; label: string }> | undefined) ?? [];
  if (items.length === 0) return [];
  const width = c.size.w - 2 * c.size.margin;
  const longest = items.reduce((a, b) => (b.value.length > a.value.length ? b : a)).value;
  const sizes = items.length <= 2 ? [200, 176, 160, 144, 128, 112, 96, 80] : [160, 144, 128, 112, 96, 80, 64];
  const size = fitSize(longest, width, sizes, 1);
  return items.map((f, i) => group(`figure-${i}`, {
    display: 'flex', 'flex-direction': 'column', 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(G * 3),
  }, [
    words(`figure-${i}-value`, 'figure', f.value, c.theme, c.scale, 0, { colour: colour('ink'), extra: { 'font-size': px(size) } }),
    words(`figure-${i}-label`, 'lead', f.label, c.theme, c.scale, 0, { colour: colour('muted') }),
  ])).filter((k): k is DesignElement => Boolean(k));
}

/**
 * A report table set for a page with few rows: the header in the label style, each row at its natural height with a hairline
 * under it, and no padding at the outer edges, so the rules and the figures meet the margins. The body type is set at a step
 * up the scale (a negative step is larger), so a short table is still read from across a desk.
 */
function reportTable(c: BuildCtx, id: string, data: TableData, step: number): DesignElement {
  const body = roleAt(c.scale, 'body', step);
  const labelRole = roleAt(c.scale, 'label', 0);
  const last = data.columns.length - 1;
  const cell = (tag: 'th' | 'td', text: string, i: number, key: string, header: boolean): DesignElement => {
    const left = i === 0 ? '0' : px(G * 2);
    const right = i === last ? '0' : px(G * 2);
    const rowPad = data.rows.length > 12 ? G * 2 : data.rows.length > 4 ? G * 3 : G * 5;
    const top = header ? '0' : px(rowPad);
    const bottom = header ? px(G * 2) : px(rowPad);
    const style: Style = header ? {
      'font-family': token('font-sans'), 'font-size': px(labelRole.size), 'font-weight': '600', color: colour('muted'),
      'text-transform': 'uppercase', 'letter-spacing': '0.1em',
    } : {
      'font-family': token('font-sans'), 'font-size': px(body.size), 'line-height': String(body.line), color: colour('ink'),
    };
    return el(key, tag, {
      'text-align': i === 0 ? 'left' : 'right',
      padding: `${top} ${right} ${bottom} ${left}`,
      'border-bottom': header ? `${px(c.theme.weight.rule)} solid ${colour('ink')}` : `${px(c.theme.weight.hairline)} solid ${colour('line')}`,
      'vertical-align': 'top',
      ...style,
    }, [{ text }]);
  };
  const head = el(`${id}-head`, 'tr', {}, data.columns.map((t, i) => cell('th', t, i, `${id}-0-${i}`, true)));
  const rows = data.rows.map((r, ri) => el(`${id}-row-${ri}`, 'tr', {}, r.map((t, i) => cell('td', t, i, `${id}-${ri + 1}-${i}`, false))));
  return el(id, 'table', { width: '100%', 'border-collapse': 'collapse', 'table-layout': 'auto' }, [
    el(`${id}-thead`, 'thead', {}, [head]),
    el(`${id}-tbody`, 'tbody', {}, rows),
  ]);
}

const label = (c: BuildCtx, name: string, colourName = 'accent') => c.text(name, 'label', { colour: colour(colourName) });

/** The running title and page number at the foot of an inside page. Either side may be left out. */
function runningFoot(c: BuildCtx): DesignElement | undefined {
  return group('foot', {
    display: 'flex', 'flex-direction': 'row', 'justify-content': 'space-between', 'align-items': 'baseline', gap: px(G * 4),
    'border-top': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'padding-top': px(G * 2), 'flex-shrink': '0',
  }, [
    c.text('running', 'small', { colour: colour('muted') }),
    c.text('page_no', 'small', { colour: colour('muted'), align: 'right' }),
  ]);
}

const RUNNING_SLOTS = [
  { kind: 'text' as const, name: 'running', required: false, hint: 'The running title at the foot of each inside page, up to 60 characters.', max: 60, role: 'small' as const },
  { kind: 'text' as const, name: 'page_no', required: false, hint: 'The page number, such as "2".', max: 4, role: 'small' as const },
];

/**
 * The price menu's rows and title sized to the page. Rows keep their padding while the page allows; then the padding steps
 * down to the smallest, then the row type steps down to 14 px (the body minimum), and the title takes the largest size that
 * still fits beside them. Display faces count at 0.66 em a character, 1.25 em a line and 0.32 em of padding (see build.ts).
 */
function menuFit(c: BuildCtx, sides: Array<Array<{ value: string; label: string }>>, size: number, pad: number, headingSize: number, titleSizes: number[]): { rowSize: number; rowPad: number; titleSize: number } {
  const m = c.size.margin;
  const title = String(c.content.title ?? '');
  const titleW = c.size.w - 2 * m;
  const avail = c.size.h - 2 * m - 150;
  const sideW = (c.size.w - 2 * m - c.size.gutter * 3) / 2;
  // A row's label wraps in the room its price leaves, so a long label takes two lines.
  const rowsH = (rows: Array<{ value: string; label: string }>, rs: number, p: number) => rows.reduce((h, r) => {
    const valueW = r.value.length * rs * 0.55 + G * 2;
    return h + Math.max(1, linesOf(r.label, sideW - valueW, rs, 0.55)) * rs * (28 / 18) + 2 * p + 1;
  }, 0);
  const fits = (t: number, rs: number, p: number) => {
    const head = 21 + G * 2 + linesOf(title, titleW, t, 0.66) * t * 1.25 + 0.32 * t;
    const sections = Math.max(...sides.map((rows) => headingSize * 1.57 + G * 2 + rowsH(rows, rs, p)));
    return head + G * 8 + sections <= avail;
  };
  const combos: Array<[number, number]> = [
    ...[pad, G * 3, G * 2, G].filter((p, i, all) => p <= pad && all.indexOf(p) === i).map((p): [number, number] => [p, size]),
    ...[20, 16, 14].filter((s) => s < size).map((s): [number, number] => [G, s]),
  ];
  for (const [p, rs] of combos) {
    const t = titleSizes.find((ts) => fits(ts, rs, p));
    if (t !== undefined) return { rowSize: rs, rowPad: p, titleSize: t };
  }
  const [p, rs] = combos[combos.length - 1]!;
  return { rowSize: rs, rowPad: p, titleSize: titleSizes[titleSizes.length - 1]! };
}

export const PRINT_LAYOUTS = [
  defineLayout({
    id: 'report-cover', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'open',
    purpose: 'A report cover: a full-page colour panel, the title set as large as three lines allow across its top, the subtitle under it and the date at the foot.',
    avoidWhen: 'The report is one page (use report-summary), or the cover needs a picture (use a slide cover).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The report series or department, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The report title, up to 60 characters.', max: 60, role: 'hero' },
      { kind: 'text', name: 'subtitle', required: true, hint: 'What the report covers, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'text', name: 'meta', required: false, hint: 'Date, author or organisation, up to 60 characters.', max: 60, role: 'small' },
    ],
    build(c) {
      const m = c.size.margin;
      const onField = (e: DesignElement | undefined) => (e ? withStyle(e, { color: colour('on-accent') }) : undefined);
      const titleSize = fitBox(String(c.content.title ?? ''), c.size.w - 2 * m, [160, 144, 128, 112, 96, 80, 64, 56], c.size.h * 0.5, 1.28, 5);
      // The panel is the full page. The title, its rule, the subtitle and the date form one group at the optical centre, and the
      // kicker waits at the top. With no date or kicker the group still sits in the middle, so no band of colour is left bare.
      const main = group('cover-main', { display: 'flex', 'flex-direction': 'column', gap: px(G * 4), margin: 'auto 0' }, [
        onField(c.text('title', 'hero', { colour: colour('on-accent'), extra: { 'font-size': px(titleSize) } })),
        bar('cover-rule', '96px', c.theme.weight.rule, 'on-accent'),
        onField(c.text('subtitle', 'lead', { colour: colour('on-accent'), extra: { 'font-size': px(fitBox(String(c.content.subtitle ?? ''), c.size.w - 2 * m, [40, 36, 32, 28, 24, 20, 18], c.size.h * 0.2, 1.75, 5)) } })),
        onField(c.text('meta', 'small', { colour: colour('on-accent') })),
      ]);
      const field = el('field', 'div', {
        background: colour('accent'), width: '100%', height: px(c.size.h), 'box-sizing': 'border-box', padding: px(m),
        display: 'flex', 'flex-direction': 'column', gap: px(G * 4),
      }, [
        onField(c.text('kicker', 'label', { colour: colour('on-accent') })),
        main,
      ].filter((k): k is DesignElement => Boolean(k)));
      return root(c, [field], { pad: 0, justify: 'flex-start', gap: 0 });
    },
  }),

  defineLayout({
    id: 'report-summary', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'dense',
    purpose: 'A one-page summary: a title, a short lead, a row of key figures set large, a chart across the page and a paragraph of commentary.',
    avoidWhen: 'There is no chart (use report-memo), or the commentary runs past 260 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The report series or department, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The report title, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'One sentence that says what the report found, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'figure', name: 'figures', numeric: true, required: true, hint: 'Two or three key figures: value up to 8 characters, label up to 36.', max: 8, labelMax: 36, items: [2, 3] },
      { kind: 'chart', name: 'chart', required: false, hint: 'One chart of 3 to 6 points: labels up to 18 characters and numbers.', points: [3, 6] },
      { kind: 'text', name: 'commentary', required: true, hint: 'Two or three sentences of commentary, up to 260 characters.', max: 260, role: 'body' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const titleSize = fitSize(String(c.content.title ?? ''), c.size.w - 2 * c.size.margin, [44, 40, 36, 32, 28]);
      const chart = printBars(c, 'chart');
      if (!chart) {
        // No chart: the figures are the page's graphic. Each one is set very large, one above the next, and they share the room.
        return root(c, [
          col('head', [label(c, 'kicker'), c.text('title', 'title', sized(titleSize)), c.text('lead', 'lead', { colour: colour('muted') })], G),
          group('figures', { display: 'flex', 'flex-direction': 'column', flex: '1 1 auto', 'min-height': '0', 'justify-content': 'space-around' }, bigFigures(c)),
          group('commentary', { 'padding-top': px(G * 2) }, [c.text('commentary', 'lead', { colour: colour('ink') })]),
          runningFoot(c),
        ], { justify: 'flex-start', gap: G * 6 });
      }
      const figures = c.figures('figures', { role: 'figure', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted') });
      const figureRow = figures.length
        ? group('figures', { display: 'grid', 'grid-template-columns': `repeat(${figures.length}, minmax(0, 1fr))`, gap: px(c.size.gutter), 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(G * 2) }, figures)
        : undefined;
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title', sized(titleSize)), c.text('lead', 'lead', { colour: colour('muted') })], G),
        figureRow,
        group('visual', { display: 'flex', 'flex-direction': 'column', flex: '1 1 auto', 'min-height': '0', 'padding-top': px(G * 2) }, [chart]),
        group('commentary', { 'padding-top': px(G * 2) }, [c.text('commentary', 'lead', { colour: colour('ink') })]),
        runningFoot(c),
      ], { justify: 'flex-start', gap: G * 6 });
    },
  }),

  defineLayout({
    id: 'report-text', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'open',
    purpose: 'A text page: a standfirst and the story in one wide column when there are two paragraphs, or two columns when there are more, with a pull quote set large.',
    avoidWhen: 'The page is mostly figures (use report-summary), or there are more than six paragraphs.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The section name, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The section title, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'lead', required: true, hint: 'A standfirst, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'list', name: 'paragraphs', required: true, hint: 'Two to six paragraphs, up to 260 characters each.', max: 260, items: [2, 6] },
      { kind: 'text', name: 'pull', required: false, hint: 'A pull quote from the text, up to 160 characters.', max: 160, role: 'quote' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const wide = ((c.content.paragraphs as string[] | undefined)?.length ?? 0) <= 2;
      const paraCount = (c.content.paragraphs as string[] | undefined)?.length ?? 0;
      // Two short paragraphs are set as a reading text at a size that fills the page without a pull quote.
      const paras = c.list('paragraphs', paraCount > 3 ? 'body' : 'lead', paraCount > 3 ? { colour: colour('ink') } : { colour: colour('ink'), extra: { 'font-size': px(wide ? 26 : 20), 'line-height': '1.45' } });
      const half = Math.ceil(paras.length / 2);
      const pullSize = fitBox(String(c.content.pull ?? ''), c.size.w - 2 * c.size.margin - G * 3, [96, 88, 80, 72, 64, 56, 48, 40, 36, 32, 28, 24], c.size.h * 0.3, 1.46, 3, 0.6);
      const pull = c.text('pull', 'quote', { colour: colour('accent'), extra: { 'font-size': px(pullSize) } });
      const pullBlock = pull ? group('pull', { 'border-left': `${px(4)} solid ${colour('accent')}`, 'padding-left': px(G * 3), 'box-sizing': 'border-box' }, [pull]) : undefined;
      const text = wide
        ? group('wide', stack(G * 2), paras)
        : line('columns', [
          col('col-a', paras.slice(0, half), G * 2, { flex: '1 1 0', 'min-width': '0' }),
          col('col-b', paras.slice(half), G * 2, { flex: '1 1 0', 'min-width': '0' }),
        ], G * 4, { 'align-items': 'flex-start' });
      // Two short paragraphs with no pull quote: the title is set as large as three lines allow, and the story sits at the foot,
      // so the page reads from a large opening word down to the text and leaves one calm space between them.
      const inner = c.size.w - 2 * c.size.margin;
      const opening = wide && !pullBlock;
      const titleSize = opening
        ? fitBox(String(c.content.title ?? ''), inner, [160, 144, 128, 112, 96, 80, 72, 64, 56, 48, 44, 40, 36, 32, 28], c.size.h * 0.6, 1.25, 3)
        : fitBox(String(c.content.title ?? ''), inner, [128, 112, 96, 80, 72, 64, 56, 48, 44, 40, 36, 32, 28], c.size.h * 0.2, 1.25, 3, 0.6);
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title', sized(titleSize)), c.text('lead', opening ? 'quote' : 'lead', { colour: colour('muted') })], G),
        body('story', [opening ? group('story-rule', { 'border-top': `${px(c.theme.weight.rule)} solid ${colour('ink')}`, 'padding-top': px(G * 4) }, [text]) : text, pullBlock], { 'justify-content': opening ? 'flex-end' : 'flex-start', gap: px(G * 6), 'padding-top': px(G * 4) }),
        runningFoot(c),
      ], { justify: 'flex-start', gap: G * 4 });
    },
  }),

  defineLayout({
    id: 'report-chart', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'dense',
    purpose: 'A chart page: the finding is the title, with one chart across the full width under it and, if needed, a small table.',
    avoidWhen: 'There is no chart (use report-table or report-memo), or the finding is not one sentence.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The report series, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The finding in one sentence, up to 90 characters. It is the page title.', max: 90, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'What the chart shows, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'chart', name: 'chart', required: true, hint: 'One chart of 3 to 6 points: labels up to 18 characters and numbers.', points: [3, 6] },
      { kind: 'table', name: 'table', required: false, hint: 'A table of 2 to 4 columns and 2 to 6 rows, each cell up to 18 characters.', columns: [2, 4], rows: [2, 6], max: 18 },
      { kind: 'text', name: 'note', required: false, hint: 'How the figures were made, up to 240 characters.', max: 240, role: 'small' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const titleSize = fitSize(String(c.content.title ?? ''), c.size.w - 2 * c.size.margin, [40, 36, 32, 28]);
      const table = c.table('table', { id: 'table', rowPad: c.size.gutter * 0.4 });
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title', sized(titleSize)), c.text('lead', 'lead', { colour: colour('muted') })], G),
        group('visual', { display: 'flex', 'flex-direction': 'column', flex: '1 1 auto', gap: px(G * 6), 'min-height': '0' }, [
          printBars(c, 'chart', undefined, table ? 160 : 240),
          table,
        ]),
        group('note', {}, [c.text('note', 'small', { colour: colour('muted') })]),
        runningFoot(c),
      ], { justify: 'flex-start', gap: G * 4 });
    },
  }),

  defineLayout({
    id: 'report-table', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'dense',
    purpose: 'A table page: a plain table of up to sixteen rows with its title and a note on how it was made.',
    avoidWhen: 'The table is better as a chart (use report-chart), or it has more than six columns.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The report series, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'What the table shows, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'One sentence on what to look for, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'table', name: 'table', required: true, hint: 'Columns (2 to 6) and rows (2 to 16). Each cell up to 22 characters.', columns: [2, 6], rows: [2, 16], max: 22 },
      { kind: 'text', name: 'note', required: false, hint: 'How the figures were made, up to 240 characters.', max: 240, role: 'small' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      // Rows keep a natural height and the type is set larger; the table sits in the middle of the room left, so no row is
      // stretched across the page. Few columns take the largest type.
      const data = c.content.table as TableData | undefined;
      const few = (data?.rows.length ?? 0) <= 4;
      const grown = data ? reportTable(c, 'table', data, (data.rows.length > 12 ? 0 : data.columns.length <= 3 ? -4 : -3)) : undefined;
      const titleSize = fitSize(String(c.content.title ?? ''), c.size.w - 2 * c.size.margin, few ? [112, 104, 96, 88, 80, 72, 64, 56, 48] : [48, 44, 40, 36, 32, 28], 2);
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title', sized(titleSize)), c.text('lead', 'lead', { colour: colour('muted') })], G),
        group('table-wrap', { flex: '1 1 auto', display: 'flex', 'flex-direction': 'column', 'justify-content': 'center', 'min-height': '0' }, [grown]),
        group('note', {}, [c.text('note', 'small', { colour: colour('muted') })]),
        runningFoot(c),
      ], { justify: 'flex-start', gap: G * 4 });
    },
  }),

  defineLayout({
    id: 'report-closing', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'open',
    purpose: 'A closing page: the next steps as dated rows, each with its date and the name of the person who owns it, set as one group with the title.',
    avoidWhen: 'There are more than six steps (split them over two pages), or there is no owner or date for each step.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The report series, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The closing title, such as "What happens next", up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'One sentence on the aim, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'table', name: 'next', required: true, hint: 'Three to six steps. Columns: date, action, owner. Each cell up to 34 characters.', columns: [3, 3], rows: [3, 6], max: 34 },
      { kind: 'text', name: 'contact', required: false, hint: 'Where to send questions, up to 120 characters.', max: 120, role: 'small' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const data = c.content.next as TableData | undefined;
      const big = (data?.rows.length ?? 0) <= 3;
      const rows = (data?.rows ?? []).map((r, i) => group(`step-${i}`, {
        display: 'flex', 'flex-direction': 'row', 'align-items': 'baseline', gap: px(G * 4), 'flex': '0 0 auto',
        'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'padding': `${px(big ? G * 5 : G * 2)} 0`, 'box-sizing': 'border-box',
      }, [
        words(`step-${i}-date`, 'heading', r[0] ?? '', c.theme, c.scale, 0, { colour: colour('accent'), extra: { width: px(G * 22), 'flex-shrink': '0' } }),
        words(`step-${i}-action`, 'heading', r[1] ?? '', c.theme, c.scale, 0, { colour: colour('ink'), extra: { flex: '1 1 0', 'min-width': '0', 'font-size': px(big ? 24 : 18) } }),
        words(`step-${i}-owner`, 'small', r[2] ?? '', c.theme, c.scale, 0, { colour: colour('muted'), align: 'right', extra: { width: px(G * 24), 'flex-shrink': '0' } }),
      ]));
      const titleSize = fitSize(String(c.content.title ?? ''), c.size.w - 2 * c.size.margin, DISPLAY_TITLE, 2);
      return root(c, [
        body('plan', [
          col('head', [label(c, 'kicker'), c.text('title', 'title', sized(titleSize)), c.text('lead', 'lead', { colour: colour('muted') })], G),
          group('steps', { display: 'flex', 'flex-direction': 'column' }, rows),
        ], { 'justify-content': 'center', gap: px(G * 8) }),
        group('contact', {}, [c.text('contact', 'small', { colour: colour('muted') })]),
        runningFoot(c),
      ], { justify: 'flex-start', gap: G * 4 });
    },
  }),

  defineLayout({
    id: 'report-memo', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'open',
    purpose: 'A short memo set as a letter: the sender and the date on one line, the subject large, the text of the memo, its points, and a closing rule.',
    avoidWhen: 'The report has a chart or figures to show (use report-summary), or the text runs past 260 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'Who the memo is from, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The subject of the memo, up to 60 characters.', max: 60, role: 'heading' },
      { kind: 'text', name: 'period', required: false, hint: 'The date or period covered, up to 40 characters.', max: 40, role: 'small' },
      { kind: 'text', name: 'section', required: false, hint: 'A section heading, up to 40 characters.', max: 40, role: 'heading' },
      { kind: 'text', name: 'commentary', required: true, hint: 'The opening text of the memo, up to 260 characters.', max: 260, role: 'body' },
      { kind: 'list', name: 'points', required: true, hint: 'Three to five points, up to 120 characters each.', max: 120, items: [3, 5] },
    ],
    build(c) {
      const many = ((c.content.points as string[] | undefined)?.length ?? 0) > 3;
      // A short memo sets its few points with more air, so they keep their rhythm down the page.
      const points = c.list('points', many ? 'lead' : 'heading', { colour: colour('ink') }).map((p) => withStyle(p, {
        'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'padding': `${px(many ? G * 2 : G * 5)} 0`, 'box-sizing': 'border-box',
      }) ?? p);
      const subject = fitSize(String(c.content.title ?? ''), c.size.w - 2 * c.size.margin, [112, 104, 96, 88, 80, 72, 64, 56, 48, 44, 40, 36, 32, 28], 2);
      const opening = fitSize(String(c.content.commentary ?? ''), c.size.w - 2 * c.size.margin, [34, 32, 28, 24]);
      const header = line('memo-top', [label(c, 'kicker'), c.text('period', 'small', { colour: colour('muted'), align: 'right' })], G * 2, {
        'justify-content': 'space-between', 'align-items': 'baseline', 'border-bottom': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-bottom': px(G * 2),
      });
      return root(c, [
        header,
        body('letter', [
          col('subject', [c.text('title', 'title', sized(subject))], G),
          c.text('section', 'heading', { colour: colour('accent') }),
          c.text('commentary', 'quote', { colour: colour('ink'), extra: { 'font-size': px(opening), 'line-height': '1.3' } }),
          group('points', stack(0, { 'margin-top': px(G * 2) }), points),
        ], { 'justify-content': 'flex-start', gap: px(G * 4) }),
        bar('closing-rule', '100%', c.theme.weight.rule, 'ink'),
      ], { justify: 'flex-start', gap: G * 4 });
    },
  }),

  defineLayout({
    id: 'price-list', family: 'price', sizes: ['page'], defaultSize: 'page', density: 'open',
    purpose: 'A price list of two to thirty items: one column for up to eight, two up to sixteen, three beyond that, each row an item and its price, set as one group with the title.',
    avoidWhen: 'There are two named sections (use price-menu), or there are more than thirty items (split the list).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label such as the season, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The list title, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'table', name: 'rows', priceColumn: 1, required: true, hint: 'Two columns, Item and Price (such as $45 per 100), and two to thirty rows. Each cell up to 40 characters.', columns: [2, 2], rows: [2, 30], max: 40 },
      { kind: 'text', name: 'price_note', required: false, hint: 'A note about the prices, up to 120 characters.', max: 120, role: 'small' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const data = c.content.rows as TableData | undefined;
      const items = data?.rows ?? [];
      const n = items.length;
      const columns = n <= 8 ? 1 : n <= 16 ? 2 : 3;
      const per = Math.ceil(n / columns);
      // Few rows are set larger with more air, and a short list gets a larger title, so the rows keep their share of the page.
      const few = n <= 4;
      const size = few ? 40 : n <= 8 ? 20 : n <= 16 ? 16 : 14;
      const pad = n === 4 ? G * 6 : few ? G * 8 : n <= 8 ? G * 3 : G * 1.5;
      const priceRow = (id: string, r: string[], first: boolean) => group(id, {
        display: 'flex', 'flex-direction': 'row', 'justify-content': 'space-between', 'align-items': 'baseline', gap: px(G * 2),
        flex: '0 0 auto', 'padding': `${px(pad)} 0`, 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'box-sizing': 'border-box', ...(first && few ? { 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}` } : {}),
      }, [
        words(`${id}-item`, 'heading', r[0] ?? '', c.theme, c.scale, 0, { colour: colour('ink'), extra: { 'min-width': '0', 'font-size': px(size) } }),
        words(`${id}-price`, 'heading', r[1] ?? '', c.theme, c.scale, 0, { colour: colour('accent'), align: 'right', extra: { 'flex-shrink': '0', 'font-size': px(size) } }),
      ]);
      const cols = Array.from({ length: columns }, (_, k) => items.slice(k * per, (k + 1) * per))
        .filter((chunk) => chunk.length > 0)
        .map((chunk, k) => group(`col-${k}`, { display: 'flex', 'flex-direction': 'column', flex: '1 1 0', 'min-width': '0' }, chunk.map((r, i) => priceRow(`price-${k}-${i}`, r, i === 0))));
      return root(c, [
        body('list', [
          col('head', [label(c, 'kicker'), c.text('title', 'title', sized(fitSize(String(c.content.title ?? ''), c.size.w - 2 * c.size.margin, few ? [160, 144, 128, 112, 96, 80, 64, 56] : [56, 48, 40, 32], 2)))], G * 2),
          group('rows', { display: 'flex', 'flex-direction': 'row', gap: px(c.size.gutter * 2) }, cols),
        ], { 'justify-content': 'center', gap: px(few ? G * 12 : n > 16 ? G * 5 : G * 8) }),
        group('price-note', {}, [c.text('price_note', 'small', { colour: colour('muted') })]),
        runningFoot(c),
      ], { justify: 'flex-start', gap: G * 4 });
    },
  }),

  defineLayout({
    id: 'price-menu', family: 'price', sizes: ['page'], defaultSize: 'page', density: 'dense',
    purpose: 'A two-column menu: two named sections, each with its own rows of item and price, set large enough to fill the page.',
    avoidWhen: 'There is only one section (use price-list), or a section has more than six rows.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The menu title, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'text', name: 'left_heading', required: true, hint: 'The first section, up to 30 characters.', max: 30, role: 'heading' },
      { kind: 'figure', name: 'left_rows', numeric: true, required: true, hint: 'Two to six rows: price up to 10 characters, item up to 36.', max: 10, labelMax: 36, items: [2, 6] },
      { kind: 'text', name: 'right_heading', required: true, hint: 'The second section, up to 30 characters.', max: 30, role: 'heading' },
      { kind: 'figure', name: 'right_rows', numeric: true, required: true, hint: 'Two to six rows: price up to 10 characters, item up to 36.', max: 10, labelMax: 36, items: [2, 6] },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const counts = [c.content.left_rows, c.content.right_rows].map((v) => (Array.isArray(v) ? v.length : 0));
      const n = Math.max(...counts, 1);
      // Two or three rows a side are set large, and the menu title grows with them, so the page fills with type, not space.
      const few = n <= 3;
      const size = few ? 40 : n <= 5 ? 20 : 16;
      const pad = few ? G * 6 : n <= 5 ? G * 3 : G * 2;
      const sides = ['left_rows', 'right_rows'].map((k) => (Array.isArray(c.content[k]) ? (c.content[k] as Array<{ value: string; label: string }>) : []));
      const { rowSize, rowPad, titleSize } = menuFit(c, sides, size, pad, few ? 36 : 28, few ? [112, 104, 96, 88, 80, 72] : [72, 64, 56, 48, 44, 40, 36, 32, 28]);
      const section = (prefix: 'left' | 'right') => {
        const items = (c.content[`${prefix}_rows`] as Array<{ value: string; label: string }> | undefined) ?? [];
        const size = rowSize;
        const pad = rowPad;
        const rows = items.map((f, i) => group(`${prefix}-row-${i}`, {
          display: 'flex', 'flex-direction': 'row', 'justify-content': 'space-between', 'align-items': 'baseline', gap: px(G * 2),
          flex: '0 0 auto', 'padding': `${px(pad)} 0`, 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'box-sizing': 'border-box',
        }, [
          words(`${prefix}-row-${i}-label`, 'heading', f.label, c.theme, c.scale, 0, { colour: colour('ink'), extra: { 'min-width': '0', 'font-size': px(size) } }),
          words(`${prefix}-row-${i}-value`, 'heading', f.value, c.theme, c.scale, 0, { colour: colour('accent'), align: 'right', extra: { 'flex-shrink': '0', 'font-size': px(size) } }),
        ]));
        return col(prefix, [
          c.text(`${prefix}_heading`, 'title', { colour: colour('accent'), extra: { 'font-size': px(n <= 3 ? 36 : 28) } }),
          rows.length ? group(`${prefix}-rows`, { display: 'flex', 'flex-direction': 'column' }, rows) : undefined,
        ], G * 2, { flex: '1 1 0', 'min-width': '0', 'align-self': 'flex-start' });
      };
      return root(c, [
        body('menu', [
          col('head', [label(c, 'kicker'), c.text('title', 'title', sized(titleSize))], G * 2),
          line('sections', [section('left'), section('right')], c.size.gutter * 3, { 'align-items': 'flex-start', width: '100%' }),
        ], { 'justify-content': 'center', gap: px(G * 8) }),
        runningFoot(c),
      ], { justify: 'flex-start', gap: G * 4 });
    },
  }),

  defineLayout({
    id: 'certificate-classic', family: 'certificate', sizes: ['page-landscape', 'page'], defaultSize: 'page-landscape', density: 'open',
    purpose: 'A certificate of completion, upright or wide: a framed, centred layout with the name in large type and a seal, the group held together inside the border.',
    avoidWhen: 'The name is longer than 40 characters, or the certificate is for a team rather than a person.',
    slots: [
      { kind: 'text', name: 'school', required: true, hint: 'The issuing course or school, up to 60 characters.', max: 60, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The certificate title, up to 40 characters.', max: 40, role: 'heading' },
      { kind: 'text', name: 'name', required: true, hint: 'The person named, up to 40 characters.', max: 40, role: 'hero' },
      { kind: 'text', name: 'achievement', required: false, hint: 'What the person did, up to 90 characters.', max: 90, role: 'lead' },
      { kind: 'text', name: 'date', required: false, hint: 'The date, up to 30 characters.', max: 30, role: 'small' },
      { kind: 'text', name: 'signatory', required: false, hint: 'The signer, up to 40 characters.', max: 40, role: 'body' },
      { kind: 'text', name: 'signatory_role', required: false, hint: 'The signer role, up to 40 characters.', max: 40, role: 'small' },
    ],
    build(c) {
      const inner = c.size.w - 2 * c.size.margin;
      const nameSize = fitBox(String(c.content.name ?? ''), inner, c.size.w > c.size.h ? [128, 112, 96, 80, 64] : [144, 128, 112, 96, 80, 64], c.size.h * 0.3, 1.25, 2, 0.6);
      const titleSize = fitBox(String(c.content.title ?? ''), inner, [56, 48, 40, 32], c.size.h * 0.1, 1.25, 2, 0.6);
      const frame = { border: `${c.theme.weight.rule}px solid ${colour('accent')}`, outline: `${c.theme.weight.hairline}px solid ${colour('accent')}`, 'outline-offset': px(10) };
      const sign = (id: string, top: DesignElement | undefined, below: DesignElement | undefined) => col(id, [top, below], G, { flex: '1 1 0' });
      // The seal is a ring with a dot in it, drawn in code: the mark a certificate is given with.
      const seal = el('seal', 'div', {
        width: px(88), height: px(88), 'border-radius': '50%', border: `${c.theme.weight.heavy}px solid ${colour('accent')}`,
        display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'box-sizing': 'border-box', 'flex-shrink': '0',
      }, [el('seal-core', 'div', { width: px(54), height: px(54), 'border-radius': '50%', background: colour('accent') })]);
      return root(c, [
        group('frame', { display: 'flex', 'flex-direction': 'column', 'justify-content': 'center', flex: '1 1 auto', 'align-items': 'center', padding: px(c.size.margin * 0.7), ...frame, 'text-align': 'center', gap: px(c.size.w > c.size.h ? G * 6 : G * 8), 'box-sizing': 'border-box' }, [
          c.text('school', 'label', { colour: colour('accent'), align: 'center' }),
          seal,
          c.text('title', 'title', { align: 'center', extra: { 'font-size': px(titleSize) } }),
          body('award', [
            c.text('name', 'hero', { align: 'center', extra: { 'font-size': px(nameSize), 'line-height': '1.05' } }),
            bar('name-rule', '160px', c.theme.weight.rule, 'accent'),
            c.text('achievement', 'lead', { colour: colour('muted'), align: 'center' }),
          ], { gap: px(G * 4), 'align-items': 'center', 'justify-content': 'center', flex: '0 0 auto' }),
          // With no date and no signer the signature line is left out, so the award takes the room and no blank strip is left at the foot.
          c.text('date', 'body') || c.text('signatory', 'body') ? line('signs', [
            sign('date-sign', c.text('date', 'body', { align: 'center' }), undefined),
            sign('signer-sign', c.text('signatory', 'body', { align: 'center' }), c.text('signatory_role', 'small', { colour: colour('muted'), align: 'center' })),
          ], c.size.gutter * 4, { 'align-items': 'flex-start', width: '100%' }) : undefined,
        ]),
      ], { pad: 0, justify: 'flex-start', align: 'stretch', gap: 0 });
    },
  }),

  defineLayout({
    id: 'certificate-award', family: 'certificate', sizes: ['page-landscape'], defaultSize: 'page-landscape', density: 'open',
    purpose: 'An award certificate: a band of the accent colour across the top carrying the awarding body, the title and the name large, and the date and signer on a rule at the foot when given.',
    avoidWhen: 'The name is longer than 40 characters, or there is no date or signer to show.',
    slots: [
      { kind: 'text', name: 'school', required: true, hint: 'The awarding body, up to 60 characters.', max: 60, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The award title, up to 40 characters.', max: 40, role: 'heading' },
      { kind: 'text', name: 'name', required: true, hint: 'The winner, up to 40 characters.', max: 40, role: 'hero' },
      { kind: 'text', name: 'achievement', required: false, hint: 'Why it was given, up to 90 characters.', max: 90, role: 'lead' },
      { kind: 'text', name: 'date', required: false, hint: 'The date, up to 30 characters.', max: 30, role: 'body' },
      { kind: 'text', name: 'signatory', required: false, hint: 'The signer, up to 40 characters.', max: 40, role: 'body' },
      { kind: 'text', name: 'signatory_role', required: false, hint: 'The signer role, up to 40 characters.', max: 40, role: 'small' },
    ],
    build(c) {
      const m = c.size.margin;
      const inner = c.size.w - 2 * m;
      const nameSize = fitBox(String(c.content.name ?? ''), inner, c.size.w > c.size.h ? [128, 112, 96, 80, 64] : [144, 128, 112, 96, 80, 64], c.size.h * 0.22, 1.25, 2, 0.6);
      const titleSize = fitBox(String(c.content.title ?? ''), inner, [56, 48, 40, 32, 28], c.size.h * 0.1, 1.25, 2, 0.6);
      const sign = line('signer', [
        col('date-col', [c.text('date', 'body')], G / 2, { flex: '1 1 0' }),
        col('sign-col', [c.text('signatory', 'body'), c.text('signatory_role', 'small', { colour: colour('muted') })], G / 2, { flex: '1 1 0' }),
      ], c.size.gutter * 3, { 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(G * 2) });
      // The band runs to the top and side edges and carries the awarding body inside it, so the page opens with colour and words.
      // The band takes over a quarter of the page, and the award is centred in the room below it, so no lower quarter is left bare.
      const band = el('band', 'div', {
        background: colour('accent'), height: px(Math.round(c.size.h * 0.28)), margin: `-${px(m)} -${px(m)} 0`, padding: `0 ${px(m)} ${px(G * 3)}`,
        display: 'flex', 'flex-direction': 'column', 'justify-content': 'flex-end', 'box-sizing': 'border-box', 'flex-shrink': '0',
      }, [c.text('school', 'heading', { colour: colour('on-accent') })].filter((k): k is DesignElement => Boolean(k)));
      return root(c, [
        band,
        body('award', [
          c.text('title', 'title', { colour: colour('accent'), extra: { 'font-size': px(titleSize) } }),
          c.text('name', 'hero', { extra: { 'font-size': px(nameSize), 'line-height': '1.05' } }),
          bar('name-rule', '140px', c.theme.weight.rule, 'accent'),
          c.text('achievement', 'lead', { colour: colour('muted') }),
        ], { 'justify-content': 'center', gap: px(G * 4), 'align-items': 'flex-start' }),
        sign,
      ], { justify: 'flex-start' });
    },
  }),
];
