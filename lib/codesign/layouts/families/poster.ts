/**
 * Posters: A3 upright (1080 by 1528) and A3 wide (1528 by 1080). Seven layouts, each a different shape at a glance:
 * type only, a circle with a picture, colour blocks, a drawn illustration, a programme, a full picture, and one notice.
 * Every layout is recomposed for each of its sizes, not scaled.
 */
import { colour, group, px, row, stack, words } from '../build';
import type { BuildCtx, Layout } from '../types';
import type { DesignElement } from '../../types';
import { frame, placeholder } from '../parts';
import { fitSize, motif, posterIcon } from '../parts-posters';
import { body, col, defineLayout, footer, root } from './common';

const SIZES_POSTER = ['poster', 'poster-wide'] as const;

/** The size at which one unwrapped line fills `width`, capped at `cap` and never below 40 px. */
function lineFit(text: unknown, width: number, cap: number): number {
  const s = typeof text === 'string' ? text : '';
  if (!s) return cap;
  return Math.max(40, Math.min(cap, Math.floor(width / (s.length * 0.56))));
}

/** A pill-shaped button holding one line of words. */
function pill(c: BuildCtx, id: string, text: DesignElement | undefined): DesignElement | undefined {
  if (!text) return undefined;
  return group(id, {
    display: 'inline-flex',
    background: colour('accent'),
    'border-radius': px(c.theme.radius.pill),
    padding: `${px(c.size.gutter * 0.9)} ${px(c.size.gutter * 2)}`,
    'align-self': 'flex-start',
    'align-items': 'center',
  }, [{ ...text, style: { ...text.style, color: colour('on-accent') } }]);
}

export const POSTER_LAYOUTS: Layout[] = [
  defineLayout({
    id: 'poster-type', family: 'poster', sizes: [...SIZES_POSTER], defaultSize: 'poster', density: 'open',
    purpose: 'Type only: the title fills the full width in three sizes, the largest line first.',
    avoidWhen: 'The first line is longer than 14 characters, or the poster needs a picture or a date block.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'first', required: true, hint: 'The first line, up to 14 characters. It fills the width.', max: 14, role: 'hero' },
      { kind: 'text', name: 'second', required: false, hint: 'The second line, up to 24 characters. It fills the width.', max: 24, role: 'title' },
      { kind: 'text', name: 'third', required: false, hint: 'The last line, up to 60 characters. It wraps.', max: 60, role: 'heading' },
      { kind: 'text', name: 'foot', required: false, hint: 'Where and when, up to 80 characters.', max: 80, role: 'lead' },
    ],
    build(c) {
      const inner = c.size.w - c.size.margin * 2;
      const first = c.text('first', 'hero', { extra: { 'font-size': px(lineFit(c.content.first, inner, Math.min(c.scale.hero.size * 2, c.size.h * 0.3))), 'line-height': '0.95', 'white-space': 'nowrap' } });
      const second = c.text('second', 'title', { extra: { 'font-size': px(lineFit(c.content.second, inner, Math.min(c.scale.title.size * 2, c.size.h * 0.12))), 'line-height': '1', 'white-space': 'nowrap' } });
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        body('type', [first, second, c.text('third', 'heading', { colour: colour('muted') })], { 'justify-content': 'center', gap: px(28) }),
        footer('foot', c.text('foot', 'lead', { colour: colour('muted') }), undefined),
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'poster-arch', family: 'poster', sizes: [...SIZES_POSTER], defaultSize: 'poster', density: 'open',
    purpose: 'A large circle with a picture, the title above and the date and place around it.',
    avoidWhen: 'The title is longer than 50 characters, or the poster has no date.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'picture', name: 'picture', required: false, hint: 'The picture inside the circle. Give it alt text.' },
      { kind: 'text', name: 'date', required: true, hint: 'The date, up to 40 characters.', max: 40, role: 'heading' },
      { kind: 'text', name: 'place', required: false, hint: 'The place, up to 60 characters.', max: 60, role: 'lead' },
      { kind: 'text', name: 'time', required: false, hint: 'The times, up to 60 characters.', max: 60, role: 'lead' },
    ],
    build(c) {
      const wide = c.size.key === 'poster-wide';
      const d = Math.round(Math.min(c.size.w - c.size.margin * 2, c.size.h * (wide ? 0.62 : 0.5)));
      const pic = c.picture('picture', { id: 'picture', position: 'center 40%' }) ?? placeholder('picture', d, d);
      const disc = frame('disc', c.theme, 'circle', pic, d);
      const details = [
        c.text('date', 'heading', { colour: colour('accent') }),
        c.text('place', 'lead', { colour: colour('muted') }),
        c.text('time', 'lead', { colour: colour('muted') }),
      ];
      if (wide) {
        return root(c, [
          col('text', [c.text('kicker', 'label', { colour: colour('accent') }), c.text('title', 'title', { extra: { 'font-size': px(fitSize(String(c.content.title ?? ''), (c.size.w - c.size.margin * 2 - d - c.size.gutter * 2), c.size.h * 0.5, 200, 1.1)), 'line-height': '1.1' } }), ...details], 28, { flex: '1 1 0', 'min-width': '0', 'justify-content': 'space-between' }),
          disc,
        ], { direction: 'row', justify: 'space-between', align: 'center', gap: c.size.gutter * 2 });
      }
      return root(c, [
        col('top', [c.text('kicker', 'label', { colour: colour('accent') }), c.text('title', 'heading')], 16),
        disc,
        col('bottom', details, 14),
      ], { justify: 'space-between', align: 'center' });
    },
  }),

  defineLayout({
    id: 'poster-blocks', family: 'poster', sizes: [...SIZES_POSTER], defaultSize: 'poster', density: 'dense',
    purpose: 'Colour blocks in a grid: the title, the date and the place each sit in their own block.',
    avoidWhen: 'A picture should be the main thing (use poster-picture), or the title is longer than 50 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the blocks, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 50 characters. It fills the top block.', max: 50, role: 'title' },
      { kind: 'text', name: 'date', required: true, hint: 'The date, up to 30 characters.', max: 30, role: 'heading' },
      { kind: 'text', name: 'place', required: true, hint: 'The place, up to 50 characters.', max: 50, role: 'lead' },
      { kind: 'text', name: 'time', required: false, hint: 'The times, up to 50 characters.', max: 50, role: 'lead' },
      { kind: 'text', name: 'cta', required: false, hint: 'The call to action, up to 24 characters.', max: 24, role: 'lead' },
    ],
    build(c) {
      const wide = c.size.key === 'poster-wide';
      const pad = c.size.gutter * (wide ? 0.9 : 1.0);
      const block = (id: string, bg: string, ink: string, icon: string, kids: Array<DesignElement | undefined>, extra: Record<string, string> = {}) =>
        group(id, stack(18, { background: colour(bg), color: colour(ink), padding: px(pad), 'justify-content': 'space-between', 'min-width': '0', 'min-height': '0', ...extra }), [
          posterIcon(`${id}-icon`, icon, { size: c.size.gutter * 1.8, colourName: ink }),
          ...kids,
        ]);
      const title = block('title-block', 'accent', 'on-accent', 'ticket', [c.text('title', c.size.key === 'poster-wide' ? 'lead' : 'heading', { colour: colour('on-accent') })], { 'grid-column': '1 / span 2' });
      const date = block('date-block', 'accent-2', 'on-accent-2', 'hourglass', [c.text('date', 'heading', { colour: colour('on-accent-2') })]);
      const place = block('place-block', 'accent-3', 'on-accent-3', 'map', [c.text('place', 'body', { colour: colour('on-accent-3') })]);
      const time = block('time-block', 'surface', 'ink', 'bell', [c.text('time', 'body', { colour: colour('ink') })], { 'grid-column': '1 / span 2' });
      const grid = group('grid', {
        display: 'grid',
        'grid-template-columns': 'minmax(0, 1fr) minmax(0, 1fr)',
        'grid-template-rows': wide ? 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 0.7fr)' : 'minmax(0, 1.5fr) minmax(0, 1fr) minmax(0, 0.7fr)',
        gap: px(c.size.gutter * 0.5),
        flex: '1 1 auto',
        'min-height': '0',
      }, [title, date, place, time]);
      return root(c, [c.text('kicker', 'label', { colour: colour('accent') }), grid, pill(c, 'cta-button', c.text('cta', 'lead'))], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'poster-drawing', family: 'poster', sizes: [...SIZES_POSTER], defaultSize: 'poster', density: 'open',
    purpose: 'One large drawn illustration (sun and waves, stacked shapes, a plant or a bicycle wheel) with a title.',
    avoidWhen: 'The poster needs a real picture or more than two lines of details.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'text', name: 'motif', required: false, hint: 'The drawing: one of sun, stack, plant or wheel. Sun is the default.', max: 8, role: 'label' },
      { kind: 'text', name: 'lead', required: false, hint: 'One line under the drawing, up to 90 characters.', max: 90, role: 'lead' },
      { kind: 'text', name: 'foot', required: false, hint: 'Where and when, up to 80 characters.', max: 80, role: 'lead' },
    ],
    build(c) {
      const wide = c.size.key === 'poster-wide';
      const side = Math.round(Math.min(c.size.w - c.size.margin * 2, c.size.h * (wide ? 0.36 : 0.4)));
      const art = motif('art', String(c.content.motif ?? 'sun'), side);
      return root(c, [
        col('head', [c.text('kicker', 'label', { colour: colour('accent') }), c.text('title', 'title')], 20),
        body('drawing', [art, c.text('motif', 'label', { colour: colour('muted') }), c.text('lead', 'lead', { colour: colour('muted') })], { 'justify-content': 'center', gap: px(20), 'align-items': 'center' }),
        footer('foot', c.text('foot', 'lead', { colour: colour('muted') }), undefined),
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'poster-agenda', family: 'poster', sizes: [...SIZES_POSTER], defaultSize: 'poster', density: 'dense',
    purpose: 'A programme: a strong header band, then three to five numbered items in alternating rows.',
    avoidWhen: 'There are fewer than three items (use poster-notice), or an item needs more than 22 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label in the header, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The programme title, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'list', name: 'items', required: true, hint: 'Three to five items, up to 22 characters each.', max: 22, items: [3, 5] },
      { kind: 'text', name: 'foot', required: false, hint: 'Where and when, up to 80 characters.', max: 80, role: 'lead' },
    ],
    build(c) {
      const m = c.size.margin;
      const items = c.list('items', c.size.key === 'poster-wide' ? 'body' : 'heading', { colour: colour('ink') });
      const rows = items.map((item, i) => group(`row-${i}`, row(c.size.gutter, {
        background: colour(i % 2 === 0 ? 'surface' : 'paper'),
        padding: `${px(c.size.gutter * 0.7)} ${px(m)}`,
        'align-items': 'baseline',
      }), [words(`num-${i}`, 'heading', String(i + 1).padStart(2, '0'), c.theme, c.scale, 0, { colour: colour('accent') }), item]));
      const header = group('header', stack(18, { background: colour('accent'), padding: `${px(m)} ${px(m)}` }), [
        c.text('kicker', 'label', { colour: colour('on-accent') }),
        c.text('title', c.size.key === 'poster-wide' ? 'lead' : 'heading', { colour: colour('on-accent') }),
      ]);
      const list = group('items', stack(0, { flex: '1 1 auto', 'justify-content': 'center' }), rows);
      return root(c, [
        header,
        list,
        group('foot-wrap', { padding: `${px(m * 0.6)} ${px(m)} ${px(m)}` }, [c.text('foot', 'lead', { colour: colour('muted') })]),
      ], { pad: 0, justify: 'flex-start', gap: 0 });
    },
  }),

  defineLayout({
    id: 'poster-picture', family: 'poster', sizes: [...SIZES_POSTER], defaultSize: 'poster', density: 'open',
    purpose: 'A full picture across the whole poster, with the title and one line on a calm band along the foot.',
    avoidWhen: 'There is no picture to show (use poster-type), or the title runs past two lines.',
    slots: [
      { kind: 'picture', name: 'picture', required: false, hint: 'The full picture, edge to edge. Give it alt text. Without one, a quiet pattern holds the place.' },
      { kind: 'text', name: 'kicker', required: false, hint: 'A label on the band, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The title on the band, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'text', name: 'lead', required: false, hint: 'One line on the band, up to 120 characters.', max: 120, role: 'lead' },
    ],
    build(c) {
      const h = Math.round(c.size.h * 0.66);
      const pic = c.picture('picture', { id: 'picture', position: 'center 40%' }) ?? placeholder('picture', c.size.w, h);
      const picBox = group('visual', { height: px(h), display: 'flex', 'flex-shrink': '0' }, [pic]);
      const band = group('band', stack(16, { background: colour('surface'), padding: `${px(c.size.margin * 0.8)} ${px(c.size.margin)}`, 'justify-content': 'center', flex: '1 1 auto' }), [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading'),
        c.text('lead', 'lead', { colour: colour('muted') }),
      ]);
      return root(c, [picBox, band], { pad: 0, justify: 'flex-start', gap: 0 });
    },
  }),

  defineLayout({
    id: 'poster-notice', family: 'poster', sizes: [...SIZES_POSTER], defaultSize: 'poster', density: 'open',
    purpose: 'A notice with one message and one action, set to read from five metres: a colour field, huge words, one button.',
    avoidWhen: 'There are two or more messages, or the message is longer than 36 characters.',
    slots: [
      { kind: 'text', name: 'message', required: true, hint: 'The one message, up to 36 characters. It is set very large.', max: 36, role: 'title' },
      { kind: 'text', name: 'action', required: true, hint: 'The one action, up to 20 characters, such as "Book now".', max: 20, role: 'heading' },
      { kind: 'text', name: 'detail', required: false, hint: 'Where and when, up to 60 characters.', max: 60, role: 'lead' },
    ],
    build(c) {
      const inner = c.size.w - c.size.margin * 2;
      const size = fitSize(String(c.content.message ?? ''), inner, (c.size.h - 2 * c.size.margin) * 0.5, 300, 1.15);
      const msg = c.text('message', 'title', { colour: colour('on-accent'), extra: { 'font-size': px(size), 'line-height': '1.1' } });
      const button = group('action-button', {
        display: 'inline-flex',
        background: colour('paper'),
        'border-radius': px(c.theme.radius.pill),
        padding: `${px(c.size.gutter * 1.2)} ${px(c.size.gutter * 2.4)}`,
        'align-self': 'flex-start',
      }, [c.text('action', 'heading', { colour: colour('ink'), extra: { 'font-size': px(c.scale.heading.size * 1.5) } })]);
      return root(c, [
        body('message', [msg], { 'justify-content': 'center' }),
        col('call', [button], 36),
        c.text('detail', 'lead', { colour: colour('on-accent') }),
      ], { paper: 'accent', ink: 'on-accent', justify: 'space-between' });
    },
  }),
];
