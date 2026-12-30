/**
 * Social boards: square 1080, upright 1080 by 1350, story 1080 by 1920 and wide 1200 by 630. Seven layouts, each laid out
 * anew for every size, not scaled. Story keeps all words clear of the top and bottom 250 px, where the app's own buttons sit.
 */
import { colour, group, px, row, stack, words } from '../build';
import type { BuildCtx, Layout } from '../types';
import type { DesignElement } from '../../types';
import { disc, placeholder } from '../parts';
import { fitSize, posterIcon } from '../parts-posters';
import { body, col, defineLayout, root } from './common';

const SOCIAL = ['square', 'upright', 'story', 'wide'] as const;
const SAFE = 250;

/** Padding for a social board: story keeps its words clear of the app's buttons, the others use the size's margin. */
function padFor(c: BuildCtx): number | [number, number] {
  if (c.size.key === 'story') return [SAFE, c.size.margin];
  return c.size.margin;
}

/** A pill of one line of words in the accent colour. */
function pill(c: BuildCtx, id: string, text: DesignElement | undefined): DesignElement | undefined {
  if (!text) return undefined;
  return group(id, {
    display: 'inline-flex',
    background: colour('accent'),
    'border-radius': px(c.theme.radius.pill),
    padding: `${px(c.size.gutter * 0.6)} ${px(c.size.gutter * 1.4)}`,
    'align-self': 'flex-start',
    'align-items': 'center',
  }, [{ ...text, style: { ...text.style, color: colour('on-accent') } }]);
}

/** A row of three small discs for a carousel: the step in the series is filled, the others are a track. */
function progress(c: BuildCtx): DesignElement | undefined {
  const m = /(\d+)\s+of\s+(\d+)/i.exec(String(c.content.step ?? ''));
  if (!m) return undefined;
  const at = Number(m[1]);
  const of = Math.min(6, Math.max(1, Number(m[2])));
  const d = c.size.gutter * 0.7;
  const dots = Array.from({ length: of }, (_, i) => disc(`dot-${i}`, d, i + 1 === at ? 'accent' : 'line'));
  return group('progress', row(c.size.gutter * 0.4, { 'align-items': 'center' }), dots);
}

export const SOCIAL_LAYOUTS: Layout[] = [
  defineLayout({
    id: 'social-announce', family: 'social', sizes: [...SOCIAL], defaultSize: 'square', density: 'open',
    purpose: 'An announcement for a feed: a title, a line of detail, a call to action and a picture where there is room.',
    avoidWhen: 'The title is longer than 60 characters, or there are several announcements (use social-tips).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The announcement, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'One line of detail, up to 110 characters.', max: 110, role: 'lead' },
      { kind: 'text', name: 'cta', required: false, hint: 'The call to action, up to 24 characters.', max: 24, role: 'heading' },
      { kind: 'picture', name: 'picture', required: false, hint: 'An optional picture. Give it alt text.' },
    ],
    build(c) {
      const k = c.size.key;
      const picture = c.picture('picture', { id: 'picture' });
      // The title is sized to the room it has, so a long one steps down instead of pushing the words off the board.
      const titleSize = fitSize(String(c.content.title ?? ''), c.size.w - c.size.margin * 2, c.size.h * 0.26, c.scale.title.size, 1.1);
      const words_ = [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', k === 'wide' ? 'heading' : 'title', k === 'wide' ? {} : { extra: { 'font-size': px(titleSize), 'line-height': '1.1' } }),
        c.text('lead', 'lead', { colour: colour('muted') }),
        pill(c, 'cta-button', c.text('cta', 'heading', { colour: colour('on-accent') })),
      ];
      if (k === 'wide') {
        return root(c, [
          col('words', words_, 18, { flex: '1 1 0', 'justify-content': 'center', 'min-width': '0', padding: `0 ${px(c.size.margin * 0.6)} 0 ${px(c.size.margin)}` }),
          picture ? group('visual', { flex: '0 0 40%', display: 'flex', 'min-height': '0' }, [picture]) : undefined,
        ], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0, pad: [0, 0] });
      }
      if (k === 'upright') {
        return root(c, [
          picture ? group('visual', { height: px(c.size.h * 0.34), display: 'flex', 'flex-shrink': '0', margin: `0 ${px(-c.size.margin)}` }, [picture]) : undefined,
          body('words', words_, { 'justify-content': 'flex-end', gap: px(24) }),
        ], { justify: 'flex-start', gap: c.size.gutter });
      }
      if (k === 'story') {
        return root(c, [
          picture ? group('visual', { height: px(c.size.h * 0.32), display: 'flex', 'flex-shrink': '0', margin: `0 ${px(-c.size.margin)}` }, [picture]) : undefined,
          body('words', words_, { 'justify-content': 'center', gap: px(24) }),
        ], { pad: [SAFE, c.size.margin], justify: 'flex-start', gap: c.size.gutter });
      }
      // The square's picture bleeds off the top and sides, so the words keep the room they need below it.
      return root(c, [
        picture ? group('visual', { height: px(Math.round(c.size.h * 0.34)), display: 'flex', 'flex-shrink': '0', margin: `0 ${px(-c.size.margin)}` }, [picture]) : undefined,
        body('words', words_, { 'justify-content': 'center', gap: px(24), padding: `0 0 ${px(c.size.margin)}` }),
      ], { pad: [0, c.size.margin], justify: 'flex-start', gap: 0 });
    },
  }),

  defineLayout({
    id: 'social-quote', family: 'social', sizes: [...SOCIAL], defaultSize: 'square', density: 'open',
    purpose: 'A quotation for a feed: the words large in the middle, with who said them.',
    avoidWhen: 'The quotation is longer than 130 characters, or it needs context a feed reader will not have.',
    slots: [
      { kind: 'text', name: 'quote', required: true, hint: 'The words quoted, up to 130 characters, without quotation marks.', max: 130, role: 'quote' },
      { kind: 'text', name: 'attribution', required: false, hint: 'Who said it, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'text', name: 'role', required: false, hint: 'Their role, up to 50 characters.', max: 50, role: 'lead' },
    ],
    build(c) {
      const k = c.size.key;
      const by = col('by', [c.text('attribution', 'heading', { colour: colour('accent') }), c.text('role', 'lead', { colour: colour('muted') })], 8);
      if (k === 'wide') {
        return root(c, [
          col('words', [c.text('quote', 'title', { extra: { 'font-size': px(fitSize(String(c.content.quote ?? ''), c.size.w * 0.6, c.size.h - 2 * c.size.margin, 96, 1.25)), 'line-height': '1.1' } })], 0, { flex: '1 1 0', 'min-width': '0' }),
          col('by-col', [by], 0, { flex: '0 0 300px', 'padding-left': px(40), 'justify-content': 'flex-end', 'border-left': `${c.theme.weight.rule}px solid ${colour('accent')}` }),
        ], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 40, pad: 56 });
      }
      const q = String(c.content.quote ?? '');
      const inner = c.size.w - c.size.margin * 2;
      const vert = k === 'story' ? c.size.h - 2 * SAFE : c.size.h - 2 * c.size.margin;
      const qsize = fitSize(q, inner, vert * 0.62, k === 'story' ? 200 : 160, 1.1);
      return root(c, [
        body('words', [c.text('quote', 'quote', { extra: { 'font-size': px(qsize), 'line-height': '1.1' } })], { 'justify-content': 'flex-start' }),
        by,
      ], { pad: padFor(c), justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'social-stat', family: 'social', sizes: [...SOCIAL], defaultSize: 'square', density: 'open',
    purpose: 'One number for a feed, with what it means beside or under it.',
    avoidWhen: 'There are several numbers to compare (use a carousel of boards), or the takeaway runs past 90 characters.',
    slots: [
      { kind: 'figure', name: 'figure', numeric: true, required: true, hint: 'The number: value up to 8 characters, label up to 40.', max: 8, labelMax: 40 },
      { kind: 'text', name: 'takeaway', required: false, hint: 'What the number means, up to 90 characters.', max: 90, role: 'lead' },
      { kind: 'text', name: 'source', required: false, hint: 'Where the number comes from, up to 50 characters.', max: 50, role: 'lead' },
    ],
    build(c) {
      const k = c.size.key;
      const fig = (c.content.figure ?? { value: '', label: '' }) as { value: string; label: string };
      const inner = c.size.w - c.size.margin * 2;
      const onBlock = k === 'wide';
      const vSize = fitSize(fig.value, inner, c.size.h * (k === 'wide' ? 0.7 : 0.4), c.scale.figure.size * 1.5, 1.25);
      const figure = [
        words('figure-value', 'figure', fig.value, c.theme, c.scale, 0, { colour: colour(onBlock ? 'on-accent' : 'accent'), extra: { 'font-size': px(vSize), 'line-height': '1.15' } }),
        words('figure-label', 'heading', fig.label, c.theme, c.scale, 0, { colour: colour(onBlock ? 'on-accent' : 'ink') }),
      ];
      const note = col('note', [c.text('takeaway', 'lead', { colour: colour('ink') }), c.text('source', 'lead', { colour: colour('muted') })], 14);
      if (k === 'wide') {
        return root(c, [
          col('figure-col', figure, 6, { flex: '0 0 50%', background: colour('accent'), color: colour('on-accent'), padding: px(c.size.margin), 'justify-content': 'center', 'min-height': '0' }),
          col('note-col', [note], 0, { flex: '1 1 0', 'min-width': '0', padding: px(c.size.margin), 'justify-content': 'center' }),
        ], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0, pad: 0 });
      }
      return root(c, [
        body('figure-block', figure, { gap: px(12), 'justify-content': 'flex-start' }),
        col('note-block', [note], 0),
      ], { pad: padFor(c), justify: 'center', gap: c.size.gutter * 1.5 });
    },
  }),

  defineLayout({
    id: 'social-offer', family: 'social', sizes: [...SOCIAL], defaultSize: 'square', density: 'open',
    purpose: 'An offer for a feed: the price in a block of colour, what it is, when it ends and one call to action.',
    avoidWhen: 'The price needs more than one figure, or the end date is missing.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the offer, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'offer', required: true, hint: 'What the offer is, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'text', name: 'price', required: true, hint: 'The price, up to 8 characters, such as "$49".', max: 8, role: 'figure' },
      { kind: 'text', name: 'ends', required: true, hint: 'When it ends, up to 30 characters, such as "Ends 31 March".', max: 30, role: 'lead' },
      { kind: 'text', name: 'cta', required: false, hint: 'The call to action, up to 24 characters.', max: 24, role: 'lead' },
      { kind: 'text', name: 'terms', required: false, hint: 'The terms in one line, up to 90 characters.', max: 90, role: 'lead' },
    ],
    build(c) {
      const k = c.size.key;
      const priceBlock = group('price-block', stack(8, {
        background: colour('accent'),
        color: colour('on-accent'),
        padding: px(c.size.gutter * 1.5),
        'justify-content': 'center',
        flex: k === 'wide' ? '0 0 46%' : '1 1 auto',
        'min-height': '0',
        ...(k === 'wide' ? { padding: px(c.size.margin) } : {}),
      }), [c.text('price', 'figure', { colour: colour('on-accent') })]);
      const details = col('details', [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('offer', 'heading'),
        c.text('ends', 'lead', { colour: colour('ink') }),
        pill(c, 'cta-button', c.text('cta', 'heading', { colour: colour('on-accent') })),
      ], 18);
      const terms = c.text('terms', 'lead', { colour: colour('muted') });
      if (k === 'wide') {
        return root(c, [priceBlock, col('right', [details, terms], 16, { flex: '1 1 0', 'min-width': '0', padding: `0 ${px(c.size.margin)} 0 ${px(c.size.gutter)}`, 'justify-content': 'center' })], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0, pad: 0 });
      }
      return root(c, [priceBlock, details, terms], { pad: padFor(c), justify: 'space-between', gap: c.size.gutter });
    },
  }),

  defineLayout({
    id: 'social-event', family: 'social', sizes: [...SOCIAL], defaultSize: 'square', density: 'open',
    purpose: 'An event for a feed: a date block with the day and month, then the title, the place and the time.',
    avoidWhen: 'The event has no date, or the title is longer than 50 characters.',
    slots: [
      { kind: 'text', name: 'day', required: true, hint: 'The day of the month, up to 4 characters, such as "07".', max: 4, role: 'figure' },
      { kind: 'text', name: 'month', required: true, hint: 'The month and year, up to 12 characters, such as "July".', max: 12, role: 'heading' },
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The event title, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'text', name: 'place', required: false, hint: 'The place, up to 50 characters.', max: 50, role: 'lead' },
      { kind: 'text', name: 'time', required: false, hint: 'The times, up to 50 characters.', max: 50, role: 'lead' },
    ],
    build(c) {
      const k = c.size.key;
      const dateBlock = group('date-block', stack(4, {
        background: colour('accent'),
        color: colour('on-accent'),
        padding: px(c.size.gutter),
        'justify-content': 'center',
        'align-items': 'flex-start',
        flex: k === 'wide' || k === 'square' ? '0 0 36%' : k === 'story' ? '1 1 0' : '1 1 0',
        'min-width': '0',
        ...(k === 'wide' ? { padding: px(c.size.margin) } : {}),
      }), [c.text('day', 'figure', { colour: colour('on-accent'), ...(k === 'story' ? { extra: { 'font-size': px(Math.round(c.size.h * 0.2)), 'line-height': '1' } } : {}) }), c.text('month', 'heading', { colour: colour('on-accent') })]);
      const detail = (icon: string, id: string, text: DesignElement | undefined) =>
        (text ? group(id, row(c.size.gutter * 0.5, { 'align-items': 'center' }), [posterIcon(`${id}-icon`, icon, { size: c.size.gutter * 1.2, colourName: 'accent' }), text]) : undefined);
      const info = col('info', [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading'),
        detail('map', 'place', c.text('place', 'lead', { colour: colour('muted') })),
        detail('hourglass', 'time', c.text('time', 'lead', { colour: colour('muted') })),
      ], 18, { 'justify-content': k === 'wide' || k === 'square' ? 'center' : 'flex-start', flex: k === 'story' ? '0 0 auto' : '1 1 0', 'min-width': '0', 'min-height': '0', ...(k === 'wide' ? { padding: `0 ${px(c.size.margin)}` } : {}) });
      if (k === 'wide' || k === 'square') {
        return root(c, [dateBlock, info], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 40, pad: k === 'wide' ? 0 : padFor(c) });
      }
      return root(c, [dateBlock, info], { pad: padFor(c), justify: 'flex-start', gap: c.size.gutter * 1.5 });
    },
  }),

  defineLayout({
    id: 'social-picture', family: 'social', sizes: [...SOCIAL], defaultSize: 'square', density: 'open',
    purpose: 'A picture with a short line: the picture fills the board and one line sits on a calm band.',
    avoidWhen: 'The line is longer than 60 characters, or there is no picture and no other way to hold the board.',
    slots: [
      { kind: 'picture', name: 'picture', required: false, hint: 'The picture, edge to edge. Give it alt text. Without one, a quiet pattern holds the place.' },
      { kind: 'text', name: 'kicker', required: false, hint: 'A label on the band, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'line', required: true, hint: 'The short line, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'detail', required: false, hint: 'One line of detail under the line, up to 90 characters.', max: 90, role: 'lead' },
    ],
    build(c) {
      const k = c.size.key;
      const pic = c.picture('picture', { id: 'picture', position: 'center 40%' });
      const bandWords = [c.text('kicker', 'label', { colour: colour('accent') }), c.text('line', 'heading'), c.text('detail', 'lead', { colour: colour('muted') })];
      if (k === 'wide') {
        return root(c, [
          group('visual', { flex: '0 0 56%', display: 'flex', 'min-height': '0' }, [pic ?? placeholder('picture-wide', Math.round(c.size.w * 0.56), c.size.h)]),
          col('band', bandWords, 14, { flex: '1 1 0', 'justify-content': 'center', background: colour('surface'), padding: px(56) }),
        ], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0, pad: 0 });
      }
      const picH = Math.round(c.size.h * (k === 'story' ? 0.6 : k === 'upright' ? 0.66 : 0.6));
      const bandPad = k === 'story' ? `${px(c.size.margin)} ${px(c.size.margin)} ${px(SAFE)}` : px(c.size.margin);
      return root(c, [
        group('visual', { height: px(picH), display: 'flex', 'flex-shrink': '0', overflow: 'hidden' }, [pic ?? placeholder('picture-fallback', c.size.w, picH)]),
        group('band', stack(20, { background: colour('surface'), padding: bandPad, flex: '1 1 auto', 'justify-content': 'center' }), bandWords),
      ], { pad: 0, justify: 'flex-start', gap: 0 });
    },
  }),

  defineLayout({
    id: 'social-tips', family: 'social', sizes: [...SOCIAL], defaultSize: 'square', density: 'dense',
    purpose: 'One board of a three-board carousel: the series name, a step count, one tip set large, and a note.',
    avoidWhen: 'The tip needs more than 60 characters, or it is not one of a set of boards that belong together.',
    slots: [
      { kind: 'text', name: 'series', required: true, hint: 'The series title, the same on every board, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'step', required: true, hint: 'The step, such as "1 of 3". The same series on each board.', max: 10, role: 'label' },
      { kind: 'text', name: 'tip', required: true, hint: 'One tip, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'note', required: false, hint: 'One line of detail, up to 110 characters.', max: 110, role: 'lead' },
    ],
    build(c) {
      const k = c.size.key;
      if (k === 'wide') {
        // Two columns: the tip large at the left, with the series and step above it; the progress and note at the right.
        const tipSize = fitSize(String(c.content.tip ?? ''), c.size.w * 0.55 - c.size.margin * 2, c.size.h - c.size.margin * 2, c.scale.title.size, 1.08);
        const left = col('tip-col', [
          c.text('series', 'heading', { colour: colour('accent') }),
          c.text('tip', 'title', { extra: { 'font-size': px(tipSize), 'line-height': '1.08' } }),
          c.text('step', 'heading', { colour: colour('muted') }),
        ], 22, { flex: '0 0 55%', 'justify-content': 'space-between', padding: `0 ${px(c.size.gutter)} 0 ${px(c.size.margin)}`, 'min-width': '0' });
        const right = col('side-col', [progress(c), c.text('note', 'lead', { colour: colour('ink') })], 28, { flex: '1 1 0', 'justify-content': 'space-between', padding: `0 ${px(c.size.margin)} 0 0`, 'min-width': '0' });
        return root(c, [left, right], { pad: [c.size.margin, 0], direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0 });
      }
      const header = row(c.size.gutter, { 'justify-content': 'space-between', 'align-items': 'baseline' });
      const top = group('header', header, [
        c.text('series', 'label', { colour: colour('accent') }),
        c.text('step', 'label', { colour: colour('muted') }),
      ]);
      const tip = body('tip', [c.text('tip', 'title')], { 'justify-content': 'center' });
      const foot = col('foot', [progress(c), c.text('note', 'lead', { colour: colour('muted') })], 24);
      return root(c, [top, tip, foot], { pad: padFor(c), justify: 'space-between', gap: c.size.gutter });
    },
  }),
];

