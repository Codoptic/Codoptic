/**
 * Print: A4 pages for reports, price lists and certificates. Pages are A4 portrait (794 by 1123) and the certificate
 * also runs landscape (1123 by 794). Inside pages carry a running title and a page number at the foot. Type sits on a
 * 7 px baseline grid (see the page scale in scale.ts), so a line of text always lands on the same rhythm.
 */
import { colour, el, group, px, stack, words } from '../build';
import type { DesignElement } from '../../types';
import type { BuildCtx, TableData } from '../types';
import { bar, body, col, defineLayout, line, root, withStyle } from './common';

const G = 7;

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
    purpose: 'A report cover: a full-width colour field across the top with the title in large type, and the subtitle and date at the foot.',
    avoidWhen: 'The report is one page (use report-summary), or the cover needs a picture (use a slide cover).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The report series or department, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The report title, up to 60 characters.', max: 60, role: 'hero' },
      { kind: 'text', name: 'subtitle', required: false, hint: 'What the report covers, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'text', name: 'meta', required: false, hint: 'Date, author or organisation, up to 60 characters.', max: 60, role: 'small' },
    ],
    build(c) {
      const onField = (e: DesignElement | undefined) => (e ? withStyle(e, { color: colour('on-accent') }) : undefined);
      const field = el('field', 'div', {
        background: colour('accent'), height: px(c.size.h * 0.56), 'flex-shrink': '0',
        margin: `-${px(c.size.margin)} -${px(c.size.margin)} 0`, padding: px(c.size.margin), 'box-sizing': 'border-box',
        display: 'flex', 'flex-direction': 'column', 'justify-content': 'space-between',
      }, [onField(c.text('kicker', 'label', { colour: colour('on-accent') })), onField(c.text('title', 'hero', { colour: colour('on-accent') }))]
        .filter((k): k is DesignElement => Boolean(k)));
      return root(c, [
        field,
        group('below', { display: 'flex', 'flex-direction': 'column', 'justify-content': 'space-between', flex: '1 1 auto', 'min-height': '0', gap: px(G * 4) }, [
          c.text('subtitle', 'lead', { colour: colour('muted') }),
          c.text('meta', 'small', { colour: colour('ink') }),
        ]),
      ], { justify: 'flex-start', gap: 0 });
    },
  }),

  defineLayout({
    id: 'report-summary', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'dense',
    purpose: 'A one-page summary: a title, a short lead, a row of key figures, a chart and a paragraph of commentary.',
    avoidWhen: 'There is no chart or no key figures (use report-memo), or the commentary runs past 260 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The report series or department, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The report title, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'One sentence that says what the report found, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'figure', name: 'figures', numeric: true, required: true, hint: 'Two or three key figures: value up to 8 characters, label up to 36.', max: 8, labelMax: 36, items: [2, 3] },
      { kind: 'chart', name: 'chart', required: false, hint: 'One chart of 2 to 6 points: labels up to 18 characters and numbers.', points: [2, 6] },
      { kind: 'text', name: 'commentary', required: false, hint: 'Two or three sentences of commentary, up to 260 characters.', max: 260, role: 'body' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const figures = c.figures('figures', { role: 'title', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted') });
      const figureRow = figures.length
        ? group('figures', { display: 'grid', 'grid-template-columns': `repeat(${figures.length}, minmax(0, 1fr))`, gap: px(c.size.gutter), 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(G * 2) }, figures)
        : undefined;
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title'), c.text('lead', 'lead', { colour: colour('muted') })], G),
        figureRow,
        c.chart('chart', { id: 'chart', width: 682, height: 380, colours: [colour('chart-1')] }),
        body('commentary', [c.text('commentary', 'body')], { 'justify-content': 'flex-start', 'padding-top': px(G * 2) }),
        runningFoot(c),
      ], { justify: 'flex-start', gap: G * 4 });
    },
  }),

  defineLayout({
    id: 'report-text', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'open',
    purpose: 'A text page: the story in one wide column when there are two paragraphs, or two columns when there are more, with a pull quote.',
    avoidWhen: 'The page is mostly figures (use report-summary), or there are more than six paragraphs.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The section name, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The section title, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'A standfirst, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'list', name: 'paragraphs', required: true, hint: 'Two to six paragraphs, up to 260 characters each.', max: 260, items: [2, 6] },
      { kind: 'text', name: 'pull', required: false, hint: 'A pull quote from the text, up to 160 characters.', max: 160, role: 'quote' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const paras = c.list('paragraphs', 'body', { colour: colour('ink') });
      const pull = c.text('pull', 'hero', { colour: colour('accent') });
      const wide = paras.length <= 2;
      const pullBlock = pull ? group('pull', { 'border-left': `${px(4)} solid ${colour('accent')}`, 'padding-left': px(G * 3), 'box-sizing': 'border-box' }, [pull]) : undefined;
      // Two paragraphs read best as one wide column with the type a size up; more paragraphs go into two columns.
      const half = Math.ceil(paras.length / 2);
      const paraRole = 'lead' as const;
      const text = wide
        ? group('wide', stack(G * 2), c.list('paragraphs', paraRole, { colour: colour('ink') }))
        : line('columns', [
          col('col-a', c.list('paragraphs', paraRole, { colour: colour('ink') }).slice(0, half), G * 2, { flex: '1 1 0', 'min-width': '0' }),
          col('col-b', c.list('paragraphs', paraRole, { colour: colour('ink') }).slice(half), G * 2, { flex: '1 1 0', 'min-width': '0' }),
        ], G * 4, { 'align-items': 'flex-start' });
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title'), c.text('lead', 'lead', { colour: colour('muted') })], G),
        body('story', [text, pullBlock], { 'justify-content': 'space-between', gap: px(G * 6), 'padding-top': px(G * 2) }),
        runningFoot(c),
      ], { justify: 'flex-start', gap: G * 4 });
    },
  }),

  defineLayout({
    id: 'report-chart', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'dense',
    purpose: 'A chart page: the finding is the title, with one chart under it and, if needed, a small table.',
    avoidWhen: 'There is no chart (use report-table or report-memo), or the finding is not one sentence.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The report series, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The finding in one sentence, up to 90 characters. It is the page title.', max: 90, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'What the chart shows, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'chart', name: 'chart', required: true, hint: 'One chart of 2 to 6 points: labels up to 18 characters and numbers.', points: [2, 6] },
      { kind: 'table', name: 'table', required: false, hint: 'A table of 2 to 4 columns and 2 to 6 rows, each cell up to 18 characters.', columns: [2, 4], rows: [2, 6], max: 18 },
      { kind: 'text', name: 'note', required: false, hint: 'How the figures were made, up to 240 characters.', max: 240, role: 'small' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const chart = c.chart('chart', { id: 'chart', width: 682, height: 360, colours: [colour('chart-1')] });
      const table = c.table('table', { id: 'table' });
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title'), c.text('lead', 'lead', { colour: colour('muted') })], G),
        group('visual', { display: 'flex', 'flex-direction': 'column', flex: '1 1 auto', 'justify-content': 'space-evenly', gap: px(G * 4), 'min-height': '0' }, [
          chart,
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
    purpose: 'A closing page: the next steps as dated rows, each with its date and the name of the person who owns it.',
    avoidWhen: 'There are more than six steps (split them over two pages), or there is no owner or date for each step.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The report series, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The closing title, such as "What happens next", up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'One sentence on the aim, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'table', name: 'next', required: true, hint: 'Two to six steps. Columns: date, action, owner. Each cell up to 34 characters.', columns: [3, 3], rows: [2, 6], max: 34 },
      { kind: 'text', name: 'contact', required: false, hint: 'Where to send questions, up to 120 characters.', max: 120, role: 'small' },
      ...RUNNING_SLOTS,
    ],
    build(c) {
      const data = c.content.next as TableData | undefined;
      const rows = (data?.rows ?? []).map((r, i) => group(`step-${i}`, {
        display: 'flex', 'flex-direction': 'row', 'align-items': 'baseline', gap: px(G * 4), flex: '1 1 0', 'min-height': '0',
        'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'padding': `${px(G * 2)} 0`, 'box-sizing': 'border-box',
      }, [
        words(`step-${i}-date`, 'heading', r[0] ?? '', c.theme, c.scale, 0, { colour: colour('accent'), extra: { width: px(G * 22), 'flex-shrink': '0' } }),
        words(`step-${i}-action`, 'lead', r[1] ?? '', c.theme, c.scale, 0, { colour: colour('ink'), extra: { flex: '1 1 0', 'min-width': '0' } }),
        words(`step-${i}-owner`, 'small', r[2] ?? '', c.theme, c.scale, 0, { colour: colour('muted'), align: 'right', extra: { width: px(G * 24), 'flex-shrink': '0' } }),
      ]));
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title'), c.text('lead', 'lead', { colour: colour('muted') })], G),
        group('steps', { display: 'flex', 'flex-direction': 'column', flex: '1 1 auto', 'min-height': '0' }, rows),
        group('contact', {}, [c.text('contact', 'small', { colour: colour('muted') })]),
        runningFoot(c),
      ], { justify: 'flex-start', gap: G * 4 });
    },
  }),

  defineLayout({
    id: 'report-memo', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'open',
    purpose: 'A one-page memo: a narrow label column with the date and period, and a wide column of sections and points.',
    avoidWhen: 'The report has a chart or figures to show (use report-summary), or the commentary runs past 260 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'Who the memo is from, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The memo title, up to 60 characters.', max: 60, role: 'heading' },
      { kind: 'text', name: 'period', required: false, hint: 'The period covered, up to 40 characters.', max: 40, role: 'small' },
      { kind: 'text', name: 'section', required: false, hint: 'A section heading, up to 40 characters.', max: 40, role: 'heading' },
      { kind: 'text', name: 'commentary', required: false, hint: 'The section text, up to 260 characters.', max: 260, role: 'body' },
      { kind: 'list', name: 'points', required: false, hint: 'Two to five points, up to 120 characters each.', max: 120, items: [2, 5] },
    ],
    build(c) {
      const side = col('side', [label(c, 'kicker'), c.text('period', 'small', { colour: colour('muted') })], G, { width: px(c.size.w * 0.22), 'flex-shrink': '0' });
      const points = c.list('points', 'body', { colour: colour('ink') });
      const pointList = points.length ? group('points', stack(G * 2, { 'border-top': `${c.theme.weight.rule}px solid ${colour('line')}`, 'padding-top': px(G * 2), 'margin-top': 'auto' }), points) : undefined;
      const main = col('main', [
        col('memo-head', [
          c.text('title', 'hero'),
          c.text('section', 'heading', { colour: colour('accent') }),
          c.text('commentary', 'lead'),
        ], G * 3),
        pointList,
      ], G * 3, { flex: '1 1 0', 'min-width': '0', 'justify-content': 'space-between' });
      return root(c, [line('memo', [side, main], c.size.gutter * 2, { 'align-items': 'stretch', flex: '1 1 auto' })], { justify: 'flex-start' });
    },
  }),

  defineLayout({
    id: 'price-list', family: 'price', sizes: ['page'], defaultSize: 'page', density: 'open',
    purpose: 'A price list of four to thirty items: one column for up to eight, two up to sixteen, three beyond that, each row an item and its price.',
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
      const role = columns > 1 ? 'body' : 'heading';
      const priceRow = (id: string, r: string[]) => group(id, {
        display: 'flex', 'flex-direction': 'row', 'justify-content': 'space-between', 'align-items': 'baseline', gap: px(G * 2),
        flex: '1 1 0', 'min-height': '0', 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'box-sizing': 'border-box',
      }, [
        words(`${id}-item`, role, r[0] ?? '', c.theme, c.scale, 0, { colour: colour('ink'), extra: { 'min-width': '0' } }),
        words(`${id}-price`, role, r[1] ?? '', c.theme, c.scale, 0, { colour: colour('accent'), align: 'right', extra: { 'flex-shrink': '0' } }),
      ]);
      const cols = Array.from({ length: columns }, (_, k) => items.slice(k * per, (k + 1) * per))
        .filter((chunk) => chunk.length > 0)
        .map((chunk, k) => group(`col-${k}`, { display: 'flex', 'flex-direction': 'column', flex: '1 1 0', 'min-width': '0', 'min-height': '0' }, chunk.map((r, i) => priceRow(`price-${k}-${i}`, r))));
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title')], G),
        group('rows', { display: 'flex', 'flex-direction': 'row', gap: px(c.size.gutter * 2), flex: '1 1 auto', 'min-height': '0' }, cols),
        group('price-note', {}, [c.text('price_note', 'small', { colour: colour('muted') })]),
        runningFoot(c),
      ], { justify: 'flex-start', gap: G * 4 });
    },
  }),

  defineLayout({
    id: 'price-menu', family: 'price', sizes: ['page'], defaultSize: 'page', density: 'dense',
    purpose: 'A two-column menu: two named sections, each with its own rows of item and price.',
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
      const section = (prefix: 'left' | 'right') => {
        const rows = c.figures(`${prefix}_rows`, { role: 'heading', labelRole: 'heading', colour: colour('ink'), labelColour: colour('ink') })
          .map((r) => withStyle(r, { display: 'flex', 'flex-direction': 'row-reverse', 'justify-content': 'space-between', 'align-items': 'baseline', 'flex': '1 1 0', 'padding': `${px(G * 2)} 0`, 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}` }));
        return col(prefix, [
          c.text(`${prefix}_heading`, 'heading', { colour: colour('accent') }),
          rows.length ? group(`${prefix}-rows`, { display: 'flex', 'flex-direction': 'column', flex: '1 1 auto', 'min-height': '0' }, rows) : undefined,
        ], G * 2, { flex: '1 1 0', 'min-width': '0', 'align-self': 'stretch' });
      };
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title')], G),
        line('sections', [section('left'), section('right')], c.size.gutter * 2, { 'align-items': 'stretch', flex: '1 1 auto', 'min-height': '0' }),
        runningFoot(c),
      ], { justify: 'flex-start', gap: G * 4 });
    },
  }),

  defineLayout({
    id: 'certificate-classic', family: 'certificate', sizes: ['page-landscape', 'page'], defaultSize: 'page-landscape', density: 'open',
    purpose: 'A certificate of completion, upright or wide: a framed, centred layout with the name in large type and two signature lines.',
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
      const frame = { border: `${c.theme.weight.rule}px solid ${colour('accent')}`, outline: `${c.theme.weight.hairline}px solid ${colour('accent')}`, 'outline-offset': px(10) };
      const sign = (id: string, top: DesignElement | undefined, below: DesignElement | undefined) => col(id, [
        top ? bar(`${id}-line`, '100%', c.theme.weight.rule, 'ink') : undefined,
        top,
        below,
      ], G, { flex: '1 1 0' });
      return root(c, [
        group('frame', { display: 'flex', 'flex-direction': 'column', 'justify-content': 'space-between', flex: '1 1 auto', 'align-items': 'center', padding: px(c.size.margin * 0.7), ...frame, 'text-align': 'center', gap: px(G * 3) }, [
          c.text('school', 'label', { colour: colour('accent'), align: 'center' }),
          c.text('title', 'title', { align: 'center' }),
          // The name is set large, with a rule under it, so the middle of the certificate is held by the name rather than by air.
          body('award', [
            bar('seal', '96px', c.theme.weight.heavy),
            c.text('name', 'hero', { align: 'center', extra: { 'font-size': px(c.size.w > c.size.h ? 112 : 88), 'line-height': '1.05' } }),
            bar('name-rule', '220px', c.theme.weight.rule, 'accent'),
            c.text('achievement', 'lead', { colour: colour('muted'), align: 'center' }),
          ], { gap: px(G * 4), 'align-items': 'center' }),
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
    purpose: 'An award certificate: a band of the accent colour across the top, the title and name left-aligned, and the date and signer on a rule at the foot.',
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
      const sign = line('signer', [
        col('date-col', [c.text('date', 'body')], G / 2, { flex: '1 1 0' }),
        col('sign-col', [c.text('signatory', 'body'), c.text('signatory_role', 'small', { colour: colour('muted') })], G / 2, { flex: '1 1 0' }),
      ], c.size.gutter * 3, { 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(G * 2) });
      return root(c, [
        el('band', 'div', { height: px(18), background: colour('accent'), margin: `0 ${px(-c.size.margin)}`, 'flex-shrink': '0' }),
        body('award', [
          c.text('school', 'label', { colour: colour('accent') }),
          c.text('title', 'title'),
          c.text('name', 'hero'),
          c.text('achievement', 'lead', { colour: colour('muted') }),
        ], { 'justify-content': 'center', gap: px(G * 2) }),
        sign,
      ], { justify: 'space-between' });
    },
  }),
];
