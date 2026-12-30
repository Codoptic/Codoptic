/** Print: one-page reports, price lists and certificates. Page sizes are A4 portrait (794 by 1123) and landscape (1123 by 794). */
import { colour, el, group, px, stack } from '../build';
import type { DesignElement } from '../../types';
import type { BuildCtx } from '../types';
import { bar, body, col, defineLayout, footer, line, root, withStyle } from './common';

const label = (c: BuildCtx, name: string) => c.text(name, 'label', { colour: colour('accent') });

export const PRINT_LAYOUTS = [
  defineLayout({
    id: 'report-summary', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'dense',
    purpose: 'A one-page summary: a title, a short lead, a row of key figures, a chart and a paragraph of commentary.',
    avoidWhen: 'There is no chart or no key figures (use report-memo), or the commentary runs past 300 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The report series or department, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The report title, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'One sentence that says what the report found, up to 180 characters.', max: 180, role: 'lead' },
      { kind: 'figure', name: 'figures', numeric: true, required: true, hint: 'Two or three key figures: value up to 8 characters, label up to 36.', max: 8, labelMax: 36, items: [2, 3] },
      { kind: 'chart', name: 'chart', required: false, hint: 'One chart of 2 to 6 points: labels up to 18 characters and numbers.', points: [2, 6] },
      { kind: 'text', name: 'commentary', required: false, hint: 'Two or three sentences of commentary, up to 260 characters.', max: 260, role: 'body' },
      { kind: 'text', name: 'source', required: false, hint: 'Where the figures come from, up to 80 characters.', max: 80, role: 'small' },
    ],
    build(c) {
      const figures = c.figures('figures', { role: 'title', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted') });
      const figureRow = figures.length
        ? group('figures', { display: 'grid', 'grid-template-columns': `repeat(${figures.length}, minmax(0, 1fr))`, gap: px(c.size.gutter), 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(18) }, figures)
        : undefined;
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title'), c.text('lead', 'lead', { colour: colour('muted') })], 14),
        figureRow,
        c.chart('chart', { id: 'chart', width: 682, height: 340, colours: [colour('chart-1')] }),
        body('commentary', [c.text('commentary', 'body')], { 'justify-content': 'flex-start' }),
        footer('foot', c.text('source', 'small', { colour: colour('muted') }), undefined),
      ], { justify: 'flex-start', gap: c.size.gutter });
    },
  }),

  defineLayout({
    id: 'report-chart', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'dense',
    purpose: 'A one-page report built on one chart and a table beside it, with the finding stated above them.',
    avoidWhen: 'There is no chart (use report-memo), or the table has more than six rows.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The report series, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The report title, up to 60 characters.', max: 60, role: 'heading' },
      { kind: 'text', name: 'highlight', required: true, hint: 'The finding in one line, up to 90 characters.', max: 90, role: 'lead' },
      { kind: 'chart', name: 'chart', required: true, hint: 'One chart of 2 to 6 points: labels up to 18 characters and numbers.', points: [2, 6] },
      { kind: 'table', name: 'table', required: false, hint: 'A table of 2 to 4 columns and 2 to 6 rows, each cell up to 18 characters.', columns: [2, 4], rows: [2, 6], max: 18 },
      { kind: 'text', name: 'note', required: false, hint: 'How the figures were made, up to 240 characters.', max: 240, role: 'small' },
    ],
    build(c) {
      const chart = c.chart('chart', { id: 'chart', width: 682, height: 320, colours: [colour('chart-1')] });
      const table = c.table('table', { id: 'table' });
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'heading'), bar('rule', '48px', c.theme.weight.heavy), c.text('highlight', 'lead')], 12),
        col('chart-col', [chart], 10, { 'align-items': 'stretch' }),
        col('table-col', [table], 12, { 'min-width': '0' }),
        footer('foot', c.text('note', 'small', { colour: colour('muted') }), undefined),
      ], { justify: 'flex-start', gap: c.size.gutter * 1.5 });
    },
  }),

  defineLayout({
    id: 'report-memo', family: 'report', sizes: ['page'], defaultSize: 'page', density: 'open',
    purpose: 'A one-page memo: a narrow label column with the date and period, and a wide column of sections and points.',
    avoidWhen: 'The report has a chart or figures to show (use report-summary), or the commentary runs past 260 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'Who the memo is from, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The memo title, up to 60 characters.', max: 60, role: 'heading' },
      { kind: 'text', name: 'period', required: false, hint: 'The period covered, up to 40 characters.', max: 40, role: 'small' },
      { kind: 'text', name: 'section', required: false, hint: 'A section heading, up to 40 characters.', max: 40, role: 'heading' },
      { kind: 'text', name: 'commentary', required: false, hint: 'The section text, up to 260 characters.', max: 260, role: 'body' },
      { kind: 'list', name: 'points', required: false, hint: 'Two to five points, up to 120 characters each.', max: 120, items: [2, 5] },
    ],
    build(c) {
      const side = col('side', [label(c, 'kicker'), c.text('period', 'small', { colour: colour('muted') })], 10, { width: px(c.size.w * 0.22), 'flex-shrink': '0' });
      const points = c.list('points', 'body', { colour: colour('ink') });
      const pointList = points.length ? group('points', stack(12, { 'border-top': `${c.theme.weight.rule}px solid ${colour('line')}`, 'padding-top': px(16), 'margin-top': 'auto' }), points) : undefined;
      const main = col('main', [
        col('memo-head', [
          c.text('title', 'hero'),
          c.text('section', 'heading', { colour: colour('accent') }),
          c.text('commentary', 'lead'),
        ], 22),
        pointList,
      ], 22, { flex: '1 1 0', 'min-width': '0', 'justify-content': 'space-between' });
      return root(c, [line('memo', [side, main], c.size.gutter * 2, { 'align-items': 'flex-start', flex: '1 1 auto' })], { justify: 'flex-start' });
    },
  }),

  defineLayout({
    id: 'price-list', family: 'price', sizes: ['page'], defaultSize: 'page', density: 'open',
    purpose: 'A single column price list: each row has its item on the left and its price on the right, with a rule between rows.',
    avoidWhen: 'There are more than six rows (split the list), or two columns of sections are needed (use price-menu).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label such as the season, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The list title, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'figure', name: 'rows', numeric: true, required: true, hint: 'Two to six rows: value is the price (up to 10 characters), label the item (up to 40).', max: 10, labelMax: 40, items: [2, 6] },
      { kind: 'text', name: 'price_note', required: false, hint: 'A note about the prices, up to 120 characters.', max: 120, role: 'small' },
    ],
    build(c) {
      const rows = c.figures('rows', { role: 'heading', labelRole: 'heading', colour: colour('ink'), labelColour: colour('ink') })
        .map((r) => withStyle(r, { display: 'flex', 'flex-direction': 'row-reverse', 'justify-content': 'space-between', 'align-items': 'baseline', 'padding': `${px(22)} 0`, 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}` }));
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title')], 12),
        rows.length ? group('rows', { display: 'flex', 'flex-direction': 'column', 'justify-content': 'flex-start', flex: '1 1 auto' }, rows) : undefined,
        footer('foot', c.text('price_note', 'small', { colour: colour('muted') }), undefined),
      ], { justify: 'flex-start', gap: c.size.gutter * 1.5 });
    },
  }),

  defineLayout({
    id: 'price-menu', family: 'price', sizes: ['page'], defaultSize: 'page', density: 'dense',
    purpose: 'A two-column menu: two named sections, each with its own rows of item and price.',
    avoidWhen: 'There is only one section (use price-list), or a section has more than six rows.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The menu title, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'text', name: 'left_heading', required: true, hint: 'The first section, up to 30 characters.', max: 30, role: 'heading' },
      { kind: 'figure', name: 'left_rows', numeric: true, required: true, hint: 'Two to six rows: price up to 10 characters, item up to 36.', max: 10, labelMax: 36, items: [2, 6] },
      { kind: 'text', name: 'right_heading', required: true, hint: 'The second section, up to 30 characters.', max: 30, role: 'heading' },
      { kind: 'figure', name: 'right_rows', numeric: true, required: true, hint: 'Two to six rows: price up to 10 characters, item up to 36.', max: 10, labelMax: 36, items: [2, 6] },
    ],
    build(c) {
      const section = (prefix: 'left' | 'right') => {
        const rows = c.figures(`${prefix}_rows`, { role: 'heading', labelRole: 'heading', colour: colour('ink'), labelColour: colour('ink') })
          .map((r) => withStyle(r, { display: 'flex', 'flex-direction': 'row-reverse', 'justify-content': 'space-between', 'align-items': 'baseline', 'padding': `${px(16)} 0`, 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}` }));
        return col(prefix, [
          c.text(`${prefix}_heading`, 'title', { colour: colour('accent') }),
          rows.length ? group(`${prefix}-rows`, { display: 'flex', 'flex-direction': 'column', 'justify-content': 'flex-start', flex: '1 1 auto' }, rows) : undefined,
        ], 16, { flex: '1 1 0', 'min-width': '0', 'align-self': 'stretch' });
      };
      return root(c, [
        col('head', [label(c, 'kicker'), c.text('title', 'title')], 12),
        line('sections', [section('left'), section('right')], c.size.gutter * 2, { 'align-items': 'stretch', flex: '1 1 auto' }),
      ], { justify: 'flex-start', gap: c.size.gutter * 1.5 });
    },
  }),

  defineLayout({
    id: 'certificate-classic', family: 'certificate', sizes: ['page-landscape'], defaultSize: 'page-landscape', density: 'open',
    purpose: 'A certificate of completion: a framed, centred layout with the name in large type and two signature lines.',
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
      ], 6, { flex: '1 1 0' });
      return root(c, [
        group('frame', { display: 'flex', 'flex-direction': 'column', 'justify-content': 'space-between', flex: '1 1 auto', 'align-items': 'center', padding: px(c.size.margin * 0.7), ...frame, 'text-align': 'center', gap: px(18) }, [
          c.text('school', 'label', { colour: colour('accent'), align: 'center' }),
          c.text('title', 'heading', { align: 'center' }),
          body('award', [c.text('name', 'hero', { align: 'center' }), c.text('achievement', 'lead', { colour: colour('muted'), align: 'center' })], { gap: px(16), 'align-items': 'center' }),
          line('signs', [
            sign('date-sign', c.text('date', 'body', { align: 'center' }), undefined),
            sign('signer-sign', c.text('signatory', 'body', { align: 'center' }), c.text('signatory_role', 'small', { colour: colour('muted'), align: 'center' })),
          ], c.size.gutter * 4, { 'align-items': 'flex-start', width: '100%' }),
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
        col('date-col', [c.text('date', 'body')], 4, { flex: '1 1 0' }),
        col('sign-col', [c.text('signatory', 'body'), c.text('signatory_role', 'small', { colour: colour('muted') })], 4, { flex: '1 1 0' }),
      ], c.size.gutter * 3, { 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(18) });
      return root(c, [
        el('band', 'div', { height: px(18), background: colour('accent'), margin: `0 ${px(-c.size.margin)}`, 'flex-shrink': '0' }),
        body('award', [
          c.text('school', 'label', { colour: colour('accent') }),
          c.text('title', 'title'),
          c.text('name', 'hero'),
          c.text('achievement', 'lead', { colour: colour('muted') }),
        ], { 'justify-content': 'center', gap: px(18) }),
        sign,
      ], { justify: 'space-between' });
    },
  }),
];

