/**
 * Print: A4 pages for reports, price lists and certificates. Pages are A4 portrait (794 by 1123) and the certificate
 * also runs landscape (1123 by 794). Inside pages carry a running title and a page number at the foot. Type sits on a
 * 7 px baseline grid (see the page scale in scale.ts), so a line of text always lands on the same rhythm.
 */
import { colour, el, group, px, stack, words } from '../build';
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

/** Title sizes for the pages that carry little text: a short title is set large, a long one steps down to fit three lines. */
const DISPLAY_TITLE = [160, 144, 128, 112, 96, 80, 64, 56, 48, 44, 40, 36, 32, 28];

/** Text set at a given px size, the line height of its role kept. */
const sized = (s: number): TextOpts => ({ extra: { 'font-size': px(s) } });

/**
 * A print chart drawn in code: one column per value, its bar as tall as the value is to the largest, with the value above
 * and the label below. The bars are one SVG, so the chart reads as a picture that fills its space, and it takes the height
 * it is given or the room left on the page.
 */
function printBars(c: BuildCtx, name: string, height?: number): DesignElement | undefined {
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
    ...(height ? { height: px(height), flex: '0 0 auto' } : { flex: '1 1 0', 'min-height': px(240) }),
  }, [
    bank('chart-values', 'lead', values, 'ink', 600),
    el('chart-bars', 'svg', { width: '100%', flex: '1 1 0', 'min-height': '0', display: 'block' }, bars, { viewBox: '0 0 100 100', preserveAspectRatio: 'none' }),
    group('chart-labels', { display: 'flex', 'flex-direction': 'row', gap: px(G), 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(G) }, data.labels.map((t, i) =>
      words(`chart-label-${i}`, 'body', t, c.theme, c.scale, 0, { colour: colour('ink'), align: 'center', extra: { flex: '1 1 0', 'min-width': '0' } }))),
  ].filter((k): k is DesignElement => Boolean(k)));
  return chart;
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

export const PRINT_LAYOUTS = [
  defineLayout({
    id: 'report-cover', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'open',
    purpose: 'A report cover: a full-page colour panel, the title set as large as three lines allow across its top, the subtitle under it and the date at the foot.',
    avoidWhen: 'The report is one page (use report-summary), or the cover needs a picture (use a slide cover).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The report series or department, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The report title, up to 60 characters.', max: 60, role: 'hero' },
      { kind: 'text', name: 'subtitle', required: true, hint: 'What the report covers, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'text', name: 'meta', required: true, hint: 'Date, author or organisation, up to 60 characters.', max: 60, role: 'small' },
    ],
    build(c) {
      const m = c.size.margin;
      const onField = (e: DesignElement | undefined) => (e ? withStyle(e, { color: colour('on-accent') }) : undefined);
      const titleSize = fitSize(String(c.content.title ?? ''), c.size.w - 2 * m, [160, 144, 128, 112, 96, 80, 64, 56], 5);
      // The panel is the full page: the title is the first thing under the top margin and the date waits at the foot.
      const field = el('field', 'div', {
        background: colour('accent'), width: '100%', height: px(c.size.h), 'box-sizing': 'border-box', padding: px(m),
        display: 'flex', 'flex-direction': 'column', gap: px(G * 4),
      }, [
        onField(c.text('kicker', 'label', { colour: colour('on-accent') })),
        onField(c.text('title', 'hero', { colour: colour('on-accent'), extra: { 'font-size': px(titleSize) } })),
        onField(c.text('subtitle', 'lead', { colour: colour('on-accent'), extra: { 'font-size': px(fitSize(String(c.content.subtitle ?? ''), c.size.w - 2 * m, [40, 36, 32, 28, 24, 20, 18], 5)) } })),
        onField(c.text('meta', 'small', { colour: colour('on-accent'), extra: { 'margin-top': 'auto' } })),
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
      { kind: 'chart', name: 'chart', required: true, hint: 'One chart of 3 to 6 points: labels up to 18 characters and numbers.', points: [3, 6] },
      { kind: 'text', name: 'commentary', required: true, hint: 'Two or three sentences of commentary, up to 260 characters.', max: 260, role: 'body' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const figures = c.figures('figures', { role: 'figure', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted') });
      const figureRow = figures.length
        ? group('figures', { display: 'grid', 'grid-template-columns': `repeat(${figures.length}, minmax(0, 1fr))`, gap: px(c.size.gutter), 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(G * 2) }, figures)
        : undefined;
      const titleSize = fitSize(String(c.content.title ?? ''), c.size.w - 2 * c.size.margin, [44, 40, 36, 32, 28]);
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title', sized(titleSize)), c.text('lead', 'lead', { colour: colour('muted') })], G),
        figureRow,
        group('visual', { display: 'flex', 'flex-direction': 'column', flex: '1 1 auto', 'min-height': '0', 'padding-top': px(G * 2) }, [printBars(c, 'chart')]),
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
      { kind: 'text', name: 'pull', required: true, hint: 'A pull quote from the text, up to 160 characters.', max: 160, role: 'quote' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const wide = ((c.content.paragraphs as string[] | undefined)?.length ?? 0) <= 2;
      const paraCount = (c.content.paragraphs as string[] | undefined)?.length ?? 0;
      const paras = c.list('paragraphs', paraCount > 3 ? 'body' : 'lead', paraCount > 3 ? { colour: colour('ink') } : { colour: colour('ink'), extra: { 'font-size': px(20), 'line-height': '1.5' } });
      const half = Math.ceil(paras.length / 2);
      const pullSize = fitSize(String(c.content.pull ?? ''), c.size.w - 2 * c.size.margin - G * 3, [96, 88, 80, 72, 64, 56, 48, 40, 36, 32, 28, 24]);
      const pull = c.text('pull', 'quote', { colour: colour('accent'), extra: { 'font-size': px(pullSize) } });
      const pullBlock = pull ? group('pull', { 'border-left': `${px(4)} solid ${colour('accent')}`, 'padding-left': px(G * 3), 'box-sizing': 'border-box' }, [pull]) : undefined;
      const text = wide
        ? group('wide', stack(G * 2), paras)
        : line('columns', [
          col('col-a', paras.slice(0, half), G * 2, { flex: '1 1 0', 'min-width': '0' }),
          col('col-b', paras.slice(half), G * 2, { flex: '1 1 0', 'min-width': '0' }),
        ], G * 4, { 'align-items': 'flex-start' });
      const titleSize = fitSize(String(c.content.title ?? ''), c.size.w - 2 * c.size.margin, [128, 112, 96, 80, 72, 64, 56, 48, 44, 40, 36, 32, 28]);
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title', sized(titleSize)), c.text('lead', 'lead', { colour: colour('muted') })], G),
        body('story', [text, pullBlock], { 'justify-content': 'flex-start', gap: px(G * 6), 'padding-top': px(G * 4) }),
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
      const table = c.table('table', { id: 'table' });
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title', sized(titleSize)), c.text('lead', 'lead', { colour: colour('muted') })], G),
        group('visual', { display: 'flex', 'flex-direction': 'column', flex: '1 1 auto', gap: px(G * 6), 'min-height': '0' }, [
          printBars(c, 'chart'),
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
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title'), c.text('lead', 'lead', { colour: colour('muted') })], G),
        group('table-wrap', { flex: '1 1 auto', display: 'flex', 'flex-direction': 'column', 'min-height': '0' }, [c.table('table', { id: 'table', extra: { height: '100%' } })]),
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
      { kind: 'text', name: 'kicker', required: true, hint: 'Who the memo is from, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The subject of the memo, up to 60 characters.', max: 60, role: 'heading' },
      { kind: 'text', name: 'period', required: true, hint: 'The date or period covered, up to 40 characters.', max: 40, role: 'small' },
      { kind: 'text', name: 'section', required: false, hint: 'A section heading, up to 40 characters.', max: 40, role: 'heading' },
      { kind: 'text', name: 'commentary', required: true, hint: 'The opening text of the memo, up to 260 characters.', max: 260, role: 'body' },
      { kind: 'list', name: 'points', required: true, hint: 'Three to five points, up to 120 characters each.', max: 120, items: [3, 5] },
    ],
    build(c) {
      const many = ((c.content.points as string[] | undefined)?.length ?? 0) > 3;
      const points = c.list('points', many ? 'lead' : 'heading', { colour: colour('ink') }).map((p) => withStyle(p, {
        'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'padding': `${px(many ? G * 2 : G * 3)} 0`, 'box-sizing': 'border-box',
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
    purpose: 'A price list of four to thirty items: one column for up to eight, two up to sixteen, three beyond that, each row an item and its price, set as one group with the title.',
    avoidWhen: 'There are two named sections (use price-menu), or there are more than thirty items (split the list).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label such as the season, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The list title, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'table', name: 'rows', priceColumn: 1, required: true, hint: 'Two columns, Item and Price (such as $45 per 100), and four to thirty rows. Each cell up to 40 characters.', columns: [2, 2], rows: [4, 30], max: 40 },
      { kind: 'text', name: 'price_note', required: false, hint: 'A note about the prices, up to 120 characters.', max: 120, role: 'small' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const data = c.content.rows as TableData | undefined;
      const items = data?.rows ?? [];
      const n = items.length;
      const columns = n <= 8 ? 1 : n <= 16 ? 2 : 3;
      const per = Math.ceil(n / columns);
      // Few rows are set larger with more air, so four rows still fill their share of the page.
      const size = n <= 4 ? 26 : n <= 8 ? 20 : n <= 16 ? 16 : 14;
      const pad = n <= 4 ? G * 6 : n <= 8 ? G * 3 : G * 1.5;
      const priceRow = (id: string, r: string[]) => group(id, {
        display: 'flex', 'flex-direction': 'row', 'justify-content': 'space-between', 'align-items': 'baseline', gap: px(G * 2),
        flex: '0 0 auto', 'padding': `${px(pad)} 0`, 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'box-sizing': 'border-box',
      }, [
        words(`${id}-item`, 'heading', r[0] ?? '', c.theme, c.scale, 0, { colour: colour('ink'), extra: { 'min-width': '0', 'font-size': px(size) } }),
        words(`${id}-price`, 'heading', r[1] ?? '', c.theme, c.scale, 0, { colour: colour('accent'), align: 'right', extra: { 'flex-shrink': '0', 'font-size': px(size) } }),
      ]);
      const cols = Array.from({ length: columns }, (_, k) => items.slice(k * per, (k + 1) * per))
        .filter((chunk) => chunk.length > 0)
        .map((chunk, k) => group(`col-${k}`, { display: 'flex', 'flex-direction': 'column', flex: '1 1 0', 'min-width': '0' }, chunk.map((r, i) => priceRow(`price-${k}-${i}`, r))));
      return root(c, [
        body('list', [
          col('head', [label(c, 'kicker'), c.text('title', 'title', sized(fitSize(String(c.content.title ?? ''), c.size.w - 2 * c.size.margin, [56, 48, 40, 32])))], G * 2),
          group('rows', { display: 'flex', 'flex-direction': 'row', gap: px(c.size.gutter * 2) }, cols),
        ], { 'justify-content': 'center', gap: px(G * 8) }),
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
      { kind: 'figure', name: 'left_rows', numeric: true, required: true, hint: 'Three to six rows: price up to 10 characters, item up to 36.', max: 10, labelMax: 36, items: [3, 6] },
      { kind: 'text', name: 'right_heading', required: true, hint: 'The second section, up to 30 characters.', max: 30, role: 'heading' },
      { kind: 'figure', name: 'right_rows', numeric: true, required: true, hint: 'Three to six rows: price up to 10 characters, item up to 36.', max: 10, labelMax: 36, items: [3, 6] },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const counts = [c.content.left_rows, c.content.right_rows].map((v) => (Array.isArray(v) ? v.length : 0));
      const n = Math.max(...counts, 1);
      const size = n <= 3 ? 30 : n <= 5 ? 20 : 16;
      const pad = n <= 3 ? G * 6 : n <= 5 ? G * 3 : G * 2;
      const section = (prefix: 'left' | 'right') => {
        const items = (c.content[`${prefix}_rows`] as Array<{ value: string; label: string }> | undefined) ?? [];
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
          col('head', [label(c, 'kicker'), c.text('title', 'title', sized(fitSize(String(c.content.title ?? ''), c.size.w - 2 * c.size.margin, [72, 64, 56, 48, 44, 40, 36, 32, 28], 2)))], G * 2),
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
      const nameSize = fitSize(String(c.content.name ?? ''), inner, c.size.w > c.size.h ? [128, 112, 96, 80, 64] : [144, 128, 112, 96, 80, 64], 2);
      const titleSize = fitSize(String(c.content.title ?? ''), inner, [56, 48, 40, 32], 2);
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
      const nameSize = fitSize(String(c.content.name ?? ''), inner, c.size.w > c.size.h ? [128, 112, 96, 80, 64] : [144, 128, 112, 96, 80, 64], 2);
      const titleSize = fitSize(String(c.content.title ?? ''), inner, [56, 48, 40, 32, 28], 2);
      const sign = line('signer', [
        col('date-col', [c.text('date', 'body')], G / 2, { flex: '1 1 0' }),
        col('sign-col', [c.text('signatory', 'body'), c.text('signatory_role', 'small', { colour: colour('muted') })], G / 2, { flex: '1 1 0' }),
      ], c.size.gutter * 3, { 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(G * 2) });
      // The band runs to the top and side edges and carries the awarding body inside it, so the page opens with colour and words.
      const band = el('band', 'div', {
        background: colour('accent'), height: px(132), margin: `-${px(m)} -${px(m)} 0`, padding: `0 ${px(m)} ${px(G * 3)}`,
        display: 'flex', 'flex-direction': 'column', 'justify-content': 'flex-end', 'box-sizing': 'border-box', 'flex-shrink': '0',
      }, [c.text('school', 'label', { colour: colour('on-accent') })].filter((k): k is DesignElement => Boolean(k)));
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
