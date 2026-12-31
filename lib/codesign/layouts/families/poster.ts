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
import { body, col, defineLayout, footer, root, withStyle } from './common';

const SIZES_POSTER = ['poster', 'poster-wide'] as const;

/** The padding of a block on the wide poster. */
function m2(c: BuildCtx): number {
  return c.size.gutter * 0.9;
}

/** The size at which one unwrapped line fills `width`, capped at `cap` and never below 40 px. */
function lineFit(text: unknown, width: number, cap: number, perChar = 0.6): number {
  const s = typeof text === 'string' ? text : '';
  if (!s) return cap;
  return Math.max(40, Math.min(cap, Math.floor(width / (s.length * perChar))));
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
    purpose: 'Type only, centred: the title set huge in two lines, the last line beneath, the where and when on the foot.',
    avoidWhen: 'The first line is longer than 14 characters, or the poster needs a picture or a date block.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label on the foot, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'first', required: true, hint: 'The first line, up to 14 characters. It fills the width.', max: 14, role: 'hero' },
      { kind: 'text', name: 'second', required: false, hint: 'The second line, up to 24 characters. It fills the width.', max: 24, role: 'title' },
      { kind: 'text', name: 'when', required: false, hint: 'The date and time, up to 60 characters. Set large under the title.', max: 60, role: 'title' },
      { kind: 'text', name: 'third', required: false, hint: 'The last line, up to 60 characters. It wraps.', max: 60, role: 'heading' },
      { kind: 'text', name: 'foot', required: false, hint: 'Where and how to take part, up to 120 characters.', max: 120, role: 'lead' },
    ],
    build(c) {
      const inner = c.size.w - c.size.margin * 2;
      const first = c.text('first', 'hero', { extra: { 'font-size': px(lineFit(c.content.first, inner, Math.min(c.scale.hero.size * 2.6, c.size.h * 0.34), c.size.key === 'poster-wide' ? 0.6 : 0.64)), 'line-height': c.size.key === 'poster-wide' ? '1.1' : '1.14', 'white-space': 'nowrap', 'text-align': 'center' } });
      const second = c.text('second', 'title', { extra: { 'font-size': px(lineFit(c.content.second, inner, Math.min(c.scale.title.size * 2.4, c.size.h * 0.16), c.size.key === 'poster-wide' ? 0.6 : 0.64)), 'line-height': c.size.key === 'poster-wide' ? '1.1' : '1.12', 'white-space': 'nowrap', 'text-align': 'center' } });
      const when = c.text('when', 'title', { colour: colour('accent'), extra: { 'text-align': 'center' } });
      const third = c.text('third', 'heading', { colour: colour('muted'), extra: { 'text-align': 'center' } });
      return root(c, [
        body('type', [first, second, when, third], { gap: px(c.size.key === 'poster-wide' ? 44 : 88) }),
        footer('foot', c.text('kicker', 'label', { colour: colour('accent') }), c.text('foot', 'lead', { colour: colour('muted') })),
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'poster-arch', family: 'poster', sizes: [...SIZES_POSTER], defaultSize: 'poster', density: 'open',
    purpose: 'A tall arch-topped window holding the picture, with the date set large under it and the title and place beside.',
    avoidWhen: 'The title is longer than 50 characters, or the poster has no date.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'picture', name: 'picture', required: false, hint: 'The picture inside the arch. Give it alt text.' },
      { kind: 'text', name: 'date', required: true, hint: 'The date, up to 40 characters.', max: 40, role: 'heading' },
      { kind: 'text', name: 'place', required: false, hint: 'The place, up to 60 characters.', max: 60, role: 'lead' },
      { kind: 'text', name: 'time', required: false, hint: 'The times, up to 60 characters.', max: 60, role: 'lead' },
    ],
    build(c) {
      const wide = c.size.key === 'poster-wide';
      const m = c.size.margin;
      // The arch: a window with a round top, as wide as it is tall over two-thirds of the height on the wide poster.
      const archH = wide ? c.size.h - m * 2 : Math.round(c.size.h * 0.46);
      const archW = wide ? Math.round(archH * 0.62) : c.size.w - m * 2;
      const pic = c.picture('picture', { id: 'picture', position: 'center 40%' }) ?? placeholder('picture', archW, archH);
      const arch = withStyle(frame('arch-frame', c.theme, 'arch', pic, archW), { width: px(archW), height: px(archH) });
      const colW = c.size.w - m * 2 - archW - m;
      const titleSize = wide ? fitSize(String(c.content.title ?? ''), colW, c.size.h * 0.4, c.scale.hero.size, 1.05) : undefined;
      const date = c.text('date', 'title', { colour: colour('accent'), extra: { 'font-size': px(Math.min(c.scale.title.size, wide ? c.size.h * 0.09 : c.size.w * 0.09)), 'line-height': '1.1' } });
      const words = [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', wide ? 'title' : 'heading', titleSize ? { extra: { 'font-size': px(titleSize), 'line-height': '1.05' } } : {}),
        date,
        c.text('place', 'lead', { colour: colour('muted') }),
        c.text('time', 'lead', { colour: colour('muted') }),
      ];
      if (wide) {
        return root(c, [col('text', words, 24, { flex: '1 1 0', 'min-width': '0', 'justify-content': 'center' }), arch], { direction: 'row', justify: 'space-between', align: 'center', gap: m });
      }
      return root(c, [arch, col('words', words, 14, { 'justify-content': 'flex-end' })], { justify: 'space-between', align: 'stretch' });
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
      if (wide) {
        // Two columns: the title large in a block at the left, the date, place and times in blocks stacked at the right.
        const leftW = Math.round(c.size.w * 0.52);
        const titleSize = fitSize(String(c.content.title ?? ''), leftW - m2(c) * 2, c.size.h * 0.55, c.scale.title.size, 1.05);
        const titleBlock = group('title-block', stack(18, { background: colour('accent'), color: colour('on-accent'), padding: px(m2(c)), 'justify-content': 'space-between', 'min-height': '0', flex: '1 1 0' }), [
          posterIcon('title-block-icon', 'ticket', { size: c.size.gutter * 1.8, colourName: 'on-accent' }),
          c.text('title', 'title', { colour: colour('on-accent'), extra: { 'font-size': px(titleSize), 'line-height': '1.05' } }),
        ]);
        // Each side block's words are sized to fit that block: its inner width, and a third of the grid's height less padding and icon.
        const sideW = c.size.w - c.size.margin * 2 - leftW - c.size.gutter * 0.5;
        const innerW = sideW - m2(c) * 2;
        const innerH = (c.size.h * 0.6) / 3 - m2(c) * 2 - c.size.gutter * 1.8 - 18;
        const dateSize = fitSize(String(c.content.date ?? ''), innerW, innerH, c.scale.title.size, 1.05);
        const placeSize = fitSize(String(c.content.place ?? ''), innerW, innerH, c.scale.title.size, 1.15);
        const timeSize = fitSize(String(c.content.time ?? ''), innerW, innerH, c.scale.title.size, 1.15);
        const stacked = [
          block('date-block', 'accent-2', 'on-accent-2', 'calendar', [c.text('date', 'title', { colour: colour('on-accent-2'), extra: { 'font-size': px(dateSize), 'line-height': '1.05' } })]),
          block('place-block', 'accent-3', 'on-accent-3', 'map', [c.text('place', 'heading', { colour: colour('on-accent-3'), extra: { 'font-size': px(placeSize), 'line-height': '1.15' } })]),
          block('time-block', 'surface', 'ink', 'bell', [c.text('time', 'heading', { colour: colour('ink'), extra: { 'font-size': px(timeSize), 'line-height': '1.15' } })]),
        ];
        const side = group('side', stack(c.size.gutter * 0.5, { flex: '1 1 0', 'min-width': '0', 'min-height': '0' }), stacked);
        const cta = pill(c, 'cta-button', c.text('cta', 'heading'));
        return root(c, [c.text('kicker', 'label', { colour: colour('accent') }), group('grid', row(c.size.gutter * 0.5, { flex: '1 1 auto', 'min-height': '0' }), [titleBlock, side]), cta], { justify: 'space-between' });
      }
      const title = block('title-block', 'accent', 'on-accent', 'ticket', [c.text('title', c.size.key === 'poster-wide' ? 'lead' : 'heading', { colour: colour('on-accent') })], { 'grid-column': '1 / span 2' });
      const date = block('date-block', 'accent-2', 'on-accent-2', 'calendar', [c.text('date', 'heading', { colour: colour('on-accent-2') })]);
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
    purpose: 'One large drawing chosen by event (music, food, sport and so on) bleeding off three sides, with the title set at the foot.',
    avoidWhen: 'The poster needs a real picture or more than two lines of details.',
    slots: [
      { kind: 'text', name: 'drawing', required: false, hint: 'The drawing, one of: sun, stack, plant, wheel, music, food, sport, market, talk, garden, sea, winter. Not printed. Leave out for sun.', max: 10, choices: ['sun', 'stack', 'plant', 'wheel', 'music', 'food', 'sport', 'market', 'talk', 'garden', 'sea', 'winter'] },
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the drawing, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 40 characters. It is set at the foot.', max: 40, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'One line under the title, up to 90 characters.', max: 90, role: 'lead' },
      { kind: 'text', name: 'foot', required: false, hint: 'Where and when, up to 80 characters.', max: 80, role: 'lead' },
    ],
    build(c) {
      // The drawing is picked from a fixed list; its name is never printed, so no name can reach the page as words.
      const which = String(c.content.drawing ?? 'sun');
      const m = c.size.margin;
      const kicker = c.text('kicker', 'label', { colour: colour('accent') });
      const lead = c.text('lead', 'lead', { colour: colour('muted') });
      const foot = c.text('foot', 'lead', { colour: colour('muted') });
      if (c.size.key === 'poster-wide') {
        // Words in a column on the left, the drawing filling the right side and bleeding off the top, bottom and right.
        const frameW = Math.round(c.size.w * 0.46);
        const colW = c.size.w - frameW - m * 2.6;
        const titleSize = fitSize(String(c.content.title ?? ''), colW, c.size.h * 0.42, c.scale.hero.size, 1.1);
        const title = c.text('title', 'title', { extra: { 'font-size': px(titleSize), 'line-height': '1.05' } });
        const art = withStyle(motif('art', which, c.size.h), { 'flex-shrink': '0' });
        const frame = group('drawing', { width: px(frameW), height: px(c.size.h), margin: `${px(-m)} 0`, overflow: 'hidden', display: 'flex', 'justify-content': 'center', 'align-items': 'flex-start', 'flex-shrink': '0' }, [art]);
        const text = col('text', [kicker, title, lead, foot], 28, { flex: '1 1 0', 'min-width': '0', 'justify-content': 'space-between', padding: `0 ${px(m * 0.6)} 0 ${px(m)}` });
        return root(c, [text, frame], { pad: [m, 0], direction: 'row', justify: 'space-between', align: 'stretch', gap: m * 0.8 });
      }
      // Upright: the drawing bleeds off the top, left and right across the upper part, and the title is set at the foot.
      // The whole drawing, square and centred at the top: nothing is sliced, so it never reads as a crop across the poster.
      const side = Math.round(c.size.w * 0.66);
      const art = withStyle(motif('art', which, side), { 'flex-shrink': '0' });
      // The frame spans the full width of the poster: the board's side margins are cancelled, so the drawing is centred on the poster.
      const frame = group('drawing', { height: px(side), width: px(c.size.w), margin: `0 ${px(-m)}`, display: 'flex', 'justify-content': 'center', 'align-items': 'flex-start', 'flex-shrink': '0' }, [art]);
      const titleSize = fitSize(String(c.content.title ?? ''), c.size.w - m * 2, c.size.h * 0.2, c.scale.hero.size, 1.1);
      const title = c.text('title', 'title', { extra: { 'font-size': px(titleSize), 'line-height': '1.05' } });
      return root(c, [frame, col('foot-col', [kicker, title, lead, foot], 16)], { pad: [m, m], justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'poster-agenda', family: 'poster', sizes: [...SIZES_POSTER], defaultSize: 'poster', density: 'dense',
    purpose: 'A programme: a strong header band, then three to five numbered items in alternating rows.',
    avoidWhen: 'There are fewer than three items (use poster-notice), or an item needs more than 22 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label in the header, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The programme title, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'text', name: 'when', required: false, hint: 'The date and time, up to 60 characters. Set large under the title.', max: 60, role: 'heading' },
      { kind: 'list', name: 'items', required: true, hint: 'Three to five items, up to 22 characters each.', max: 22, items: [3, 5] },
      { kind: 'text', name: 'foot', required: false, hint: 'Where and how to take part, up to 120 characters.', max: 120, role: 'lead' },
    ],
    build(c) {
      const m = c.size.margin;
      if (c.size.key === 'poster-wide') {
        // Two columns: the programme title large on an accent panel at the left, the items large in rows at the right.
        const panelW = Math.round(c.size.w * 0.4);
        const titleSize = fitSize(String(c.content.title ?? ''), panelW - m * 2, c.size.h * 0.5, c.scale.hero.size, 1.02);
        const panel = group('header', stack(28, { background: colour('accent'), padding: `${px(m)}`, 'justify-content': 'space-between', 'min-width': '0', width: px(panelW), 'flex-shrink': '0' }), [
          c.text('kicker', 'label', { colour: colour('on-accent') }),
          c.text('title', 'title', { colour: colour('on-accent'), extra: { 'font-size': px(titleSize), 'line-height': '1.02' } }),
          c.text('foot', 'lead', { colour: colour('on-accent') }),
        ]);
        const wideItems = c.list('items', 'heading', { colour: colour('ink') });
        const wideRows = wideItems.map((item, i) => group(`row-${i}`, row(c.size.gutter, {
          background: colour(i % 2 === 0 ? 'surface' : 'paper'),
          padding: `${px(c.size.gutter)} ${px(m)}`,
          'align-items': 'baseline',
          flex: '1 1 0',
          'align-content': 'center',
        }), [words(`num-${i}`, 'heading', String(i + 1).padStart(2, '0'), c.theme, c.scale, 0, { colour: colour('accent') }), item]));
        const list = group('items', stack(0, { flex: '1 1 auto', 'min-width': '0', 'justify-content': 'center', padding: `${px(m)} 0` }), wideRows);
        return root(c, [panel, list], { pad: 0, direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0 });
      }
      const items = c.list('items', 'heading', { colour: colour('ink') });
      // Rows share the room between the header and the foot, so the programme fills the poster top to bottom.
      const rows = items.map((item, i) => group(`row-${i}`, row(c.size.gutter, {
        background: colour(i % 2 === 0 ? 'surface' : 'paper'),
        padding: `0 ${px(m)}`,
        'align-items': 'center',
        flex: '1 1 0',
        'min-height': '0',
      }), [words(`num-${i}`, 'heading', String(i + 1).padStart(2, '0'), c.theme, c.scale, 0, { colour: colour('accent') }), item]));
      const header = group('header', stack(18, { background: colour('accent'), padding: `${px(m)} ${px(m)}` }), [
        c.text('kicker', 'label', { colour: colour('on-accent') }),
        c.text('title', 'heading', { colour: colour('on-accent') }),
        c.text('when', 'heading', { colour: colour('on-accent') }),
      ]);
      const list = group('items', stack(0, { flex: '1 1 auto', 'min-height': '0' }), rows);
      return root(c, [
        header,
        list,
        group('foot-wrap', { padding: `${px(m * 0.6)} ${px(m)} ${px(m)}` }, [c.text('foot', 'lead', { colour: colour('muted') })]),
      ], { pad: 0, justify: 'flex-start', gap: 0 });
    },
  }),

  defineLayout({
    id: 'poster-details', family: 'poster', sizes: [...SIZES_POSTER], defaultSize: 'poster', density: 'dense',
    purpose: 'A flyer with its details: a large title, the date and time in accent under it, a short lead, detail rows and a foot band.',
    avoidWhen: 'There are more than six details, a detail runs past 40 characters, or the lead or foot runs past 120 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label above the title, up to 32 characters.', max: 32, role: 'label' },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 50 characters. It is set large and wraps.', max: 50, role: 'hero' },
      { kind: 'text', name: 'when', required: false, hint: 'The date and time, up to 60 characters. Set large in the accent colour under the title.', max: 60, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'A short description, up to 120 characters.', max: 120, role: 'lead' },
      { kind: 'list', name: 'details', required: false, hint: 'Up to six details, each "Label: value", up to 40 characters.', max: 40, items: [1, 6] },
      { kind: 'text', name: 'foot', required: false, hint: 'The place, price, contact and call to action, up to 120 characters.', max: 120, role: 'lead' },
    ],
    build(c) {
      const m = c.size.margin;
      const wide = c.size.key === 'poster-wide';
      const rows = c.list('details', 'body', { colour: colour('ink') });
      // Detail rows alternate a tint, so each reads as one line of a table. Two columns only on the wide poster, and only past four rows.
      const rowEls = (items: typeof rows, offset: number) => items.map((item, i) => group(`row-${i + offset}`, { background: colour((i + offset) % 2 === 0 ? 'surface' : 'paper'), padding: `${px(c.size.gutter * 0.2)} ${px(c.size.gutter * 0.5)}` }, [item]));
      if (wide) {
        // With no detail rows the words fill the whole width, so the panel is the poster; otherwise the rows take the right side.
        const sparseWide = rows.length === 0;
        const panelW = sparseWide ? c.size.w : Math.round(c.size.w * 0.42);
        const panelInner = panelW - m * 2;
        const titleSize = fitSize(String(c.content.title ?? ''), panelInner, c.size.h * 0.42, c.scale.hero.size * (sparseWide ? 0.9 : 0.6), 1.12);
        const whenSize = fitSize(String(c.content.when ?? ''), panelInner, c.size.h * 0.2, c.scale.title.size * 0.9, 1.2);
        const onAccent = colour('on-accent');
        const panel = group('panel', stack(28, { background: colour('accent'), padding: px(m), 'justify-content': sparseWide ? 'center' : 'space-between', width: px(panelW), 'flex-shrink': '0', 'min-width': '0' }), [
          col('panel-top', [
            c.text('kicker', 'label', { colour: onAccent, extra: { 'line-height': '1.4' } }),
            c.text('title', 'hero', { colour: onAccent, extra: { 'font-size': px(titleSize), 'line-height': '1.12' } }),
            c.text('when', 'title', { colour: onAccent, extra: { 'font-size': px(whenSize), 'line-height': '1.2' } }),
            c.text('lead', 'lead', { colour: onAccent }),
          ], 28),
          c.text('foot', 'lead', { colour: onAccent }),
        ]);
        const half = Math.ceil(rows.length / 2);
        const twoColumns = rows.length > 4;
        if (sparseWide) return root(c, [panel], { pad: 0, direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0 });
        const listEl = twoColumns
          ? group('details-columns', row(c.size.gutter, { 'align-items': 'flex-start' }), [
            group('details-a', stack(0, { flex: '1 1 0', 'min-width': '0' }), rowEls(rows.slice(0, half), 0)),
            group('details-b', stack(0, { flex: '1 1 0', 'min-width': '0' }), rowEls(rows.slice(half), half)),
          ])
          : body('details', rowEls(rows, 0), { gap: px(0) });
        const right = group('details-area', stack(0, { flex: '1 1 0', 'min-width': '0', padding: px(m), 'justify-content': 'center' }), [listEl]);
        return root(c, [panel, right], { pad: 0, direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0 });
      }
      // Each block has a share of the poster's height, and its type is fitted to that share. The kicker, the gaps and the foot's padding are counted too:
      // the title 15%, the date 7%, the lead 8%, the foot 9%, and up to six rows of about 63 px. With no detail rows the words are few, so the head takes more room and sits in the middle.
      const h = c.size.h;
      const inner = c.size.w - m * 2;
      const sparse = rows.length === 0;
      const titleSize = fitSize(String(c.content.title ?? ''), inner, h * (sparse ? 0.26 : 0.15), c.scale.hero.size * 0.6, 1.12);
      const whenSize = fitSize(String(c.content.when ?? ''), inner, h * (sparse ? 0.12 : 0.07), c.scale.title.size * 0.9, 1.2);
      const leadSize = fitSize(String(c.content.lead ?? ''), inner, h * (sparse ? 0.26 : 0.08), sparse ? c.scale.hero.size * 0.28 : c.scale.lead.size, 1.4);
      const footInner = inner - c.size.gutter * 1.2;
      const footSize = fitSize(String(c.content.foot ?? ''), footInner, h * 0.09, c.scale.body.size + 4, 1.35);
      const head = col('head', [
        c.text('kicker', 'label', { colour: colour('accent'), extra: { 'line-height': '1.4' } }),
        c.text('title', 'hero', { extra: { 'font-size': px(titleSize), 'line-height': '1.12' } }),
        c.text('when', 'title', { colour: colour('accent'), extra: { 'font-size': px(whenSize), 'line-height': '1.2' } }),
        c.text('lead', 'lead', { colour: colour('muted'), extra: { 'font-size': px(leadSize), 'line-height': '1.4' } }),
      ], 16, { 'flex-shrink': '0' });
      const foot = c.text('foot', 'lead', { colour: colour('on-accent'), extra: { 'font-size': px(footSize), 'line-height': '1.35' } });
      const band = foot ? group('foot-band', { background: colour('accent'), 'border-radius': px(c.theme.radius.md), padding: `${px(c.size.gutter * 0.6)} ${px(m * 0.6)}`, 'flex-shrink': '0' }, [foot]) : undefined;
      return root(c, [head, body('details', rowEls(rows, 0), { gap: px(0) }), band], { justify: sparse && !band ? 'center' : 'space-between', gap: 16 });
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
      if (c.size.key === 'poster-wide') {
        // Two columns: the picture bleeds off the left, top and bottom; the title large on a calm band at the right.
        const picW = Math.round(c.size.w * 0.56);
        const pic = c.picture('picture', { id: 'picture', position: 'center 40%' }) ?? placeholder('picture', picW, c.size.h);
        const visual = group('visual', { width: px(picW), height: px(c.size.h), display: 'flex', 'flex-shrink': '0', overflow: 'hidden' }, [withStyle(pic, { 'flex-shrink': '0' })]);
        const bandW = c.size.w - picW;
        const titleSize = fitSize(String(c.content.title ?? ''), bandW - c.size.margin * 2, c.size.h * 0.5, c.scale.hero.size, 1.05);
        const band = group('band', stack(24, { background: colour('surface'), padding: px(c.size.margin), 'justify-content': 'center', flex: '1 1 0', 'min-width': '0' }), [
          c.text('kicker', 'label', { colour: colour('accent') }),
          c.text('title', 'title', { extra: { 'font-size': px(titleSize), 'line-height': '1.05' } }),
          c.text('lead', 'lead', { colour: colour('muted') }),
        ]);
        return root(c, [visual, band], { pad: 0, direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0 });
      }
      const h = Math.round(c.size.h * 0.6);
      const pic = c.picture('picture', { id: 'picture', position: 'center 40%' }) ?? placeholder('picture', c.size.w, h);
      // The picture gives up height to a long band of words, so the band never runs past the foot of the poster.
      const picBox = group('visual', { height: px(h), display: 'flex', 'flex-shrink': '1', 'min-height': '0' }, [pic]);
      const band = group('band', stack(16, { background: colour('surface'), padding: px(c.size.margin), 'justify-content': 'center', flex: '1 1 auto' }), [
        c.text('title', 'title', { extra: { 'font-size': px(fitSize(String(c.content.title ?? ''), c.size.w - c.size.margin * 2, c.size.h * 0.15, c.scale.hero.size, 1.05)), 'line-height': '1.05' } }),
        c.text('lead', 'lead', { colour: colour('muted') }),
        c.text('kicker', 'label', { colour: colour('accent') }),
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
