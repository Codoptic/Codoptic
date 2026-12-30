/**
 * Social boards: square 1080, upright 1080 by 1350, story 1080 by 1920 and wide 1200 by 630. Seven layouts, each laid out
 * anew for every size, not scaled. A story keeps all words clear of the top 14% and bottom 20%, where the app's own buttons sit.
 */
import { colour, group, px, row, stack, words } from '../build';
import type { BuildCtx, Layout } from '../types';
import type { DesignElement } from '../../types';
import { disc, placeholder } from '../parts';
import { fitSize, posterIcon } from '../parts-posters';
import { bar, body, col, defineLayout, root, withStyle, type RootOpts } from './common';

const SOCIAL = ['square', 'upright', 'story', 'wide'] as const;
/** A story's words stay clear of the top 14% and bottom 20%, where the app puts its own bars. */
export const STORY_TOP = Math.ceil(1920 * 0.14);
export const STORY_BOTTOM = Math.ceil(1920 * 0.2);

/** A social board frame. A story also keeps its bottom 20% clear, so every layout on it respects the app's bars. */
function sroot(c: BuildCtx, children: Array<DesignElement | undefined | false | null>, o: RootOpts = {}): DesignElement {
  const story = c.size.key === 'story';
  const r = root(c, children, story ? { ...o, pad: [STORY_TOP, c.size.margin] } : o);
  return story ? withStyle(r, { 'padding-bottom': px(STORY_BOTTOM) }) ?? r : r;
}

/**
 * The largest size from cap down at which the text sets in at most `lines` lines inside maxH, with no word broken.
 * A short line takes the largest step the width allows; a long one steps down rather than running to a fourth line.
 * A display role carries 0.16 em of padding above and below its lines, so that is counted in the height too.
 */
export function fitLines(text: string, w: number, maxH: number, cap: number, lines: number, lineHeight = 1.1): number {
  const words_ = text.split(/\s+/).filter(Boolean);
  for (let size = Math.floor(cap); size >= 24; size -= 2) {
    const perLine = Math.max(1, Math.floor(w / (size * 0.6)));
    if (words_.some((word) => word.length > perLine)) continue;
    let n = 1;
    let cur = 0;
    for (const word of words_) {
      const need = cur === 0 ? word.length : cur + 1 + word.length;
      if (need > perLine && cur > 0) {
        n += 1;
        cur = word.length;
      } else cur = need;
    }
    if (n <= lines && n * size * lineHeight + 0.32 * size <= maxH) return size;
  }
  return 24;
}

/** A pill of one line of words. On a colour ground the pill takes the paper colour, so it still reads. */
function pill(c: BuildCtx, id: string, text: DesignElement | undefined, bg = 'accent', fg = 'on-accent'): DesignElement | undefined {
  if (!text) return undefined;
  return group(id, {
    display: 'inline-flex',
    background: colour(bg),
    'border-radius': px(c.theme.radius.pill),
    padding: `${px(c.size.gutter * 0.6)} ${px(c.size.gutter * 1.4)}`,
    'align-self': 'flex-start',
    'align-items': 'center',
  }, [{ ...text, style: { ...text.style, color: colour(fg) } }]);
}

/** The call to action on a solid board: a paper pill of ink words. Absent when the board has no call to action. */
function ctaPill(c: BuildCtx, role: 'heading' | 'lead' = 'heading'): DesignElement | undefined {
  return pill(c, 'cta-button', c.text('cta', role, { colour: colour('ink') }), 'paper', 'ink');
}

/**
 * The largest size at which a price fits its width on one line. Price faces are wide, so each character is counted at 0.7 em,
 * and a price is never broken across two lines.
 */
function priceFit(text: string, width: number, cap: number): number {
  const size = Math.floor(width / (Math.max(1, text.length) * 0.7));
  return Math.max(24, Math.min(Math.floor(cap), size));
}

/** Narrows a list of optional elements to the ones drawn. */
function isElement(e: DesignElement | undefined): e is DesignElement {
  return e !== undefined;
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
      // Without a picture the board is a full colour ground: the title is set as large as the width allows, in at most three lines.
      const solid = !picture;
      const title = String(c.content.title ?? '');
      // A solid wide board gives its right third to the call-to-action block, so its words get the left seven tenths.
      const textW = k === 'wide' ? (solid ? c.size.w * 0.7 - c.size.margin * 1.6 : c.size.w * 0.6 - c.size.margin * 1.6) : c.size.w - c.size.margin * 2;
      // A wide board keeps room under its title for a kicker, a lead of up to three lines and a call to action.
      const maxH = k === 'wide' ? c.size.h - c.size.margin * 2 - 260 : c.size.h * (solid ? 0.5 : k === 'story' ? 0.16 : 0.26);
      const titleSize = fitLines(title, k === 'wide' && solid ? textW * 0.94 : textW, maxH, k === 'wide' || (k === 'story' && solid) ? (k === 'story' ? 200 : 150) : c.scale.hero.size, 3, 1.05);
      const onSolid = solid ? { colour: colour('on-accent') } : {};
      const kicker = c.text('kicker', 'label', { colour: colour(solid ? 'on-accent' : 'accent') });
      const titleEl = c.text('title', 'title', { ...onSolid, extra: { 'font-size': px(titleSize), 'line-height': '1.1' } });
      const lead = c.text('lead', 'lead', { colour: colour(solid ? 'on-accent' : 'muted') });
      const cta = pill(c, 'cta-button', c.text('cta', 'heading', { colour: colour(solid ? 'ink' : 'on-accent') }), solid ? 'paper' : 'accent', solid ? 'ink' : 'on-accent');
      const words_ = [kicker, titleEl, lead, cta];
      if (solid && k === 'square') {
        // A colour ground with one strong element: a night-ink block across the foot that carries the call to action.
        const rule = bar('title-rule', px(c.size.gutter * 3.5), c.theme.weight.heavy * 2, 'on-accent');
        const block = group('cta-block', { ...row(c.size.gutter, { 'align-items': 'center', 'justify-content': 'center' }), background: colour('ink'), height: px(Math.round(c.size.h * 0.26)), 'flex-shrink': '0', margin: `0 ${px(-c.size.margin)} ${px(-c.size.margin)}` }, [disc('cta-disc', Math.round(c.size.h * 0.12), 'paper'), ctaPill(c)].filter(isElement));
        return sroot(c, [kicker, body('words', [rule, titleEl, lead], { 'justify-content': 'center', gap: px(32) }), block], { paper: 'accent', ink: 'on-accent', justify: 'space-between', gap: c.size.gutter });
      }
      if (solid && k !== 'wide') {
        // A colour ground: the kicker sits at the top and the title group at the optical centre. A short rule under the title
        // is the group's anchor, and a story's call to action sits at the foot of its safe area.
        const rule = bar('title-rule', px(c.size.gutter * 3.5), c.theme.weight.heavy * 2, 'on-accent');
        if (k === 'story') return sroot(c, [kicker, body('words', [rule, titleEl, lead], { 'justify-content': 'center', gap: px(32) }), cta], { paper: 'accent', ink: 'on-accent', justify: 'space-between', gap: c.size.gutter });
        return sroot(c, [kicker, body('words', [rule, titleEl, lead, cta], { 'justify-content': 'center', gap: px(32) })], { paper: 'accent', ink: 'on-accent', justify: 'space-between', gap: c.size.gutter });
      }
      if (solid && k === 'wide') {
        // One strong element: a night-ink block at the right that carries the call to action.
        const block = group('cta-block', { ...stack(c.size.gutter, { 'align-items': 'center', 'justify-content': 'center' }), background: colour('ink'), flex: '0 0 30%', 'min-width': '0', 'min-height': '0' }, [disc('cta-disc', Math.round(c.size.h * 0.4), 'paper'), ctaPill(c, 'lead')].filter(isElement));
        return sroot(c, [col('words', [kicker, titleEl, lead], 18, { flex: '1 1 0', 'justify-content': 'center', 'min-width': '0', padding: `0 ${px(c.size.margin * 0.6)} 0 ${px(c.size.margin)}` }), block], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0, pad: [0, 0], paper: 'accent', ink: 'on-accent' });
      }
      if (k === 'wide') {
        return sroot(c, [
          col('words', words_, 18, { flex: '1 1 0', 'justify-content': 'center', 'min-width': '0', padding: `${px(c.size.margin)} ${px(c.size.margin * 0.6)} ${px(c.size.margin)} ${px(c.size.margin)}` }),
          picture ? group('visual', { flex: '0 0 40%', display: 'flex', 'min-height': '0' }, [picture]) : undefined,
        ], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0, pad: [0, 0], ...(solid ? { paper: 'accent', ink: 'on-accent' } : {}) });
      }
      if (k === 'upright') {
        return sroot(c, [
          picture ? group('visual', { height: px(c.size.h * 0.34), display: 'flex', 'flex-shrink': '0', margin: `0 ${px(-c.size.margin)}` }, [picture]) : undefined,
          body('words', words_, { 'justify-content': 'flex-end', gap: px(24) }),
        ], { justify: 'flex-start', gap: c.size.gutter });
      }
      if (k === 'story') {
        return sroot(c, [
          // The picture gives up height first: the words keep all the room they need.
          picture ? group('visual', { height: px(c.size.h * 0.28), display: 'flex', 'flex-shrink': '1', 'min-height': '0', margin: `0 ${px(-c.size.margin)}` }, [picture]) : undefined,
          body('words', words_, { 'justify-content': 'center', gap: px(24), 'flex-shrink': '0' }),
        ], { justify: 'flex-start', gap: c.size.gutter });
      }
      // The square's picture bleeds off the top and sides, so the words keep the room they need below it.
      return sroot(c, [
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
      const by = col('by', [c.text('attribution', 'heading', { colour: colour('accent') }), c.text('role', 'lead', { colour: colour('muted') })], 8, { 'flex-shrink': '0', 'padding-bottom': px(4) });
      if (k === 'wide') {
        return sroot(c, [
          col('words', [c.text('quote', 'title', { extra: { 'font-size': px(fitSize(String(c.content.quote ?? ''), c.size.w * 0.6, c.size.h - 2 * c.size.margin, 120, 1.42)), 'line-height': '1.1' } })], 0, { flex: '1 1 0', 'min-width': '0', 'justify-content': 'center' }),
          col('by-col', [by], 0, { flex: '0 0 300px', 'padding-left': px(40), 'justify-content': 'flex-end', 'border-left': `${c.theme.weight.rule}px solid ${colour('accent')}` }),
        ], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 40, pad: 56 });
      }
      const q = String(c.content.quote ?? '');
      const inner = c.size.w - c.size.margin * 2;
      const vert = k === 'story' ? c.size.h - STORY_TOP - STORY_BOTTOM : c.size.h - 2 * c.size.margin;
      // A large quotation mark gives every portrait board a mark that means something, and a short quote is set large to fill the width.
      // The quote gets what the mark, the speaker and the spacing leave of the height.
      // A display role's box is its line plus 0.32 em of padding, so the mark's box is 1.22 em tall, and the quote's lines take 1.42 em each.
      const markSize = k === 'story' ? c.size.w * 0.3 : c.size.w * 0.22;
      const markBox = markSize * 1.42;
      const padBelow = k === 'story' ? c.size.h * 0.12 : c.size.h * 0.04;
      // A portrait or square quote is lifted by one gutter, and its speaker keeps the same place: the quote's optical centre then
      // stays near the middle whether its words make two lines or three in the face the theme draws.
      const lift = k === 'story' ? 0 : c.size.gutter;
      const qsize = fitSize(q, inner, vert - markBox - padBelow - 130, k === 'story' ? 200 : 240, 1.42);
      // The quote and its speaker sit as one group at the optical centre: a little above the middle, so the eye lands on it.
      const mark = words('quote-mark', 'hero', '\u201c', c.theme, c.scale, 0, { colour: colour('accent'), extra: { 'font-size': px(markSize), 'line-height': '1.1' } });
      return sroot(c, [
        mark,
        // The quote is lifted by the mark's height, so the quote itself stays at the optical centre.
        // A portrait or square quote keeps its speaker at the foot of the board; a story centres both under its mark.
        body('words', [c.text('quote', 'quote', { extra: { 'font-size': px(qsize), 'line-height': '1.1' } }), by], { 'justify-content': k === 'story' ? 'center' : 'space-between', gap: px(c.size.gutter * 1.5), 'padding-bottom': px(padBelow - lift), 'margin-top': px(-lift) }),
      ], { justify: 'flex-start' });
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
      const vSize = fitSize(fig.value, inner, c.size.h * (k === 'wide' ? 0.7 : 0.45), c.scale.figure.size * (k === 'story' || k === 'upright' ? 2 : 1.5), 1.25);
      // The figure is the picture: it is set as large as the width allows, with its label on the same left edge.
      const figure = [
        words('figure-value', 'figure', fig.value, c.theme, c.scale, 0, { colour: colour(onBlock ? 'on-accent' : 'accent'), extra: { 'font-size': px(vSize), 'line-height': '1.15' } }),
        words('figure-label', 'heading', fig.label, c.theme, c.scale, 0, { colour: colour(onBlock ? 'on-accent' : 'ink') }),
      ];
      const note = col('note', [c.text('takeaway', 'lead', { colour: colour('ink') }), c.text('source', 'lead', { colour: colour('muted') })], 14);
      if (k === 'wide' && !c.has('takeaway') && !c.has('source')) {
        return sroot(c, [col('figure-col', figure, 6, { flex: '1 1 0', background: colour('accent'), color: colour('on-accent'), padding: px(c.size.margin), 'justify-content': 'center', 'min-height': '0' })], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0, pad: 0 });
      }
      if (k === 'wide') {
        return sroot(c, [
          col('figure-col', figure, 6, { flex: '0 0 50%', background: colour('accent'), color: colour('on-accent'), padding: px(c.size.margin), 'justify-content': 'center', 'min-height': '0' }),
          col('note-col', [note], 0, { flex: '1 1 0', 'min-width': '0', padding: px(c.size.margin), 'justify-content': 'center' }),
        ], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0, pad: 0 });
      }
      return sroot(c, [
        body('figure-block', figure, { gap: px(12), 'justify-content': 'center' }),
        col('note-block', [note], 0),
      ], { justify: 'center', gap: c.size.gutter * 1.5 });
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
      // The price is set as large as its block's width allows, so a long price never breaks a word across two lines.
      const priceW = k === 'wide' ? c.size.w * 0.46 - c.size.margin * 2 : c.size.w - c.size.margin * 2 - c.size.gutter * 3;
      const priceSize = priceFit(String(c.content.price ?? ''), priceW, c.scale.figure.size);
      const priceBlock = group('price-block', stack(8, {
        background: colour('accent'),
        color: colour('on-accent'),
        padding: px(c.size.gutter * 1.5),
        'justify-content': 'center',
        flex: k === 'wide' ? '0 0 46%' : '1 1 auto',
        'min-height': '0',
        ...(k === 'wide' ? { padding: px(c.size.margin) } : {}),
      }), [c.text('price', 'figure', { colour: colour('on-accent'), extra: { 'font-size': px(priceSize) } })]);
      const details = col('details', [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('offer', 'heading'),
        c.text('ends', 'lead', { colour: colour('ink') }),
        pill(c, 'cta-button', c.text('cta', 'heading', { colour: colour('on-accent') })),
      ], 18);
      const terms = c.text('terms', 'lead', { colour: colour('muted') });
      if (k === 'wide') {
        return sroot(c, [priceBlock, col('right', [details, terms], 16, { flex: '1 1 0', 'min-width': '0', padding: `0 ${px(c.size.margin)} 0 ${px(c.size.gutter)}`, 'justify-content': 'center' })], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0, pad: 0 });
      }
      return sroot(c, [priceBlock, details, terms], { justify: 'space-between', gap: c.size.gutter });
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
      }), [c.text('day', 'figure', { colour: colour('on-accent'), ...(k === 'story' ? { extra: { 'font-size': px(Math.round(c.size.h * 0.2)), 'line-height': '1.1' } } : {}) }), c.text('month', 'heading', { colour: colour('on-accent') })]);
      const detail = (icon: string, id: string, text: DesignElement | undefined) =>
        (text ? group(id, row(c.size.gutter * 0.5, { 'align-items': 'center' }), [posterIcon(`${id}-icon`, icon, { size: c.size.gutter * 1.2, colourName: 'accent' }), text]) : undefined);
      const info = col('info', [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading'),
        detail('map', 'place', c.text('place', 'lead', { colour: colour('muted') })),
        detail('hourglass', 'time', c.text('time', 'lead', { colour: colour('muted') })),
      ], 18, { 'justify-content': k === 'wide' || k === 'square' ? 'center' : 'flex-start', flex: k === 'story' ? '0 0 auto' : '1 1 0', 'min-width': '0', 'min-height': '0', ...(k === 'wide' ? { padding: `0 ${px(c.size.margin)}` } : {}) });
      if (k === 'wide' || k === 'square') {
        return sroot(c, [dateBlock, info], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 40, pad: k === 'wide' ? 0 : undefined });
      }
      return sroot(c, [dateBlock, info], { justify: 'flex-start', gap: c.size.gutter * 1.5 });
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
      const bandPad = k === 'story' ? `${px(c.size.margin)} ${px(c.size.margin)} ${px(STORY_BOTTOM)}` : px(c.size.margin);
      return root(c, [
        group('visual', { height: px(picH), display: 'flex', 'flex-shrink': '1', 'min-height': '0', overflow: 'hidden' }, [pic ?? placeholder('picture-fallback', c.size.w, picH)]),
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
      const tip = String(c.content.tip ?? '');
      if (k === 'wide') {
        // Two columns: the tip large at the left, with the series and step above it; the progress and note at the right.
        const tipSize = fitLines(tip, c.size.w * 0.55 - c.size.margin * 2, c.size.h - c.size.margin * 2, 150, 3, 1.08);
        const left = col('tip-col', [
          c.text('series', 'heading', { colour: colour('accent') }),
          c.text('tip', 'title', { extra: { 'font-size': px(tipSize), 'line-height': '1.08' } }),
          c.text('step', 'heading', { colour: colour('muted') }),
        ], 22, { flex: '0 0 55%', 'justify-content': 'space-between', padding: `0 ${px(c.size.gutter)} 0 ${px(c.size.margin)}`, 'min-width': '0' });
        const right = col('side-col', [progress(c), c.text('note', 'lead', { colour: colour('ink') })], 28, { flex: '1 1 0', 'justify-content': 'flex-end', padding: `0 ${px(c.size.margin)} 0 0`, 'min-width': '0' });
        return sroot(c, [left, right], { pad: [c.size.margin, 0], direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0 });
      }
      // The step number is the graphic: a large numeral in the accent colour, with the tip under it set as large as fits.
      // The step number sits in a large accent disc: a single digit alone reads as a stray stroke at thumb size.
      const num = /(\d+)/.exec(String(c.content.step ?? ''));
      const disc_ = Math.round(Math.min(c.size.h * 0.3, 400));
      const digit = num ? words('numeral', 'hero', num[1]!, c.theme, c.scale, 0, { colour: colour('on-accent'), extra: { 'font-size': px(Math.round(disc_ * 0.62)), 'line-height': '1.1' } }) : undefined;
      const numeral = digit ? group('numeral-disc', { width: px(disc_), height: px(disc_), 'border-radius': '50%', background: colour('accent'), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0' }, [digit]) : undefined;
      // With the numeral the tip has three lines at most, so the board keeps its header, numeral and note clear of the tip.
      // The room the tip has: the board less its margins, the header and footer, the gaps, and the numeral with its own gap.
      const tipRoom = c.size.h - c.size.margin * 2 - 190 - disc_ - 24 - c.size.gutter * 3;
      const tipSize = fitLines(tip, c.size.w - c.size.margin * 2, numeral ? Math.max(c.size.h * 0.2, tipRoom) : c.size.h * 0.5, c.scale.hero.size, numeral ? 3 : 4, 1.08);
      const header = row(c.size.gutter, { 'justify-content': 'space-between', 'align-items': 'baseline' });
      const top = group('header', header, [
        c.text('series', 'label', { colour: colour('accent') }),
        c.text('step', 'label', { colour: colour('muted') }),
      ]);
      const tipBlock = body('tip-block', [numeral, c.text('tip', 'title', { extra: { 'font-size': px(tipSize), 'line-height': '1.08' } })], { 'justify-content': 'center', gap: px(24), 'padding-top': px(c.size.gutter) });
      const foot = col('foot', [progress(c), c.text('note', 'lead', { colour: colour('muted') })], 24);
      return sroot(c, [top, tipBlock, foot], { justify: 'space-between', gap: c.size.gutter });
    },
  }),
];
