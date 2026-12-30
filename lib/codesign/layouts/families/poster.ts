/** Posters: 1080 by 1528, a tall print-style board with a strong title and one clear call to action. */
import { colour, group, px, stack, words } from '../build';
import type { BuildCtx } from '../types';
import { bar, body, col, defineLayout, footer, line, root } from './common';

const button = (c: BuildCtx, name: string) => {
  const text = c.text(name, 'heading', { colour: colour('on-accent') });
  return text ? group(`${name}-button`, { display: 'inline-flex', background: colour('accent'), 'border-radius': px(c.theme.radius.pill), padding: `${px(20)} ${px(44)}`, 'align-self': 'flex-start' }, [text]) : undefined;
};

export const POSTER_LAYOUTS = [
  defineLayout({
    id: 'poster-event', family: 'poster', sizes: ['poster'], defaultSize: 'poster', density: 'open',
    purpose: 'An event poster: a huge title at the top, the date, place and time in a block at the foot, and one call to action.',
    avoidWhen: 'The title is longer than 40 characters, or the poster has no date or place.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'The series or host, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The event title, up to 40 characters.', max: 40, role: 'hero' },
      { kind: 'text', name: 'date', required: true, hint: 'The date, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'text', name: 'venue', required: false, hint: 'The place, up to 60 characters.', max: 60, role: 'lead' },
      { kind: 'text', name: 'time', required: false, hint: 'The times, up to 60 characters.', max: 60, role: 'lead' },
      { kind: 'text', name: 'cta', required: false, hint: 'The call to action, up to 24 characters.', max: 24 },
      { kind: 'picture', name: 'picture', required: false, hint: 'An optional picture band across the middle. Give it alt text.' },
    ],
    build(c) {
      const picture = c.picture('picture', { id: 'picture' });
      const band = picture ? group('visual', { height: px(c.size.h * 0.34), display: 'flex', 'flex-shrink': '0', margin: `0 ${px(-c.size.margin)}` }, [picture]) : undefined;
      return root(c, [
        col('top', [c.text('kicker', 'label', { colour: colour('accent') }), c.text('title', 'hero')], 28),
        band,
        body('details', [
          bar('rule', '100%', c.theme.weight.heavy),
          c.text('date', 'title'),
          c.text('venue', 'lead', { colour: colour('muted') }),
          c.text('time', 'lead', { colour: colour('muted') }),
        ], { 'justify-content': 'flex-end', gap: px(18) }),
        footer('foot', button(c, 'cta'), undefined),
      ], { justify: 'space-between', gap: c.size.gutter * 2 });
    },
  }),

  defineLayout({
    id: 'poster-offer', family: 'poster', sizes: ['poster'], defaultSize: 'poster', density: 'open',
    purpose: 'A promotion poster: one very large figure with what it refers to, a short line and a call to action.',
    avoidWhen: 'The offer has more than one figure to compare (use poster-agenda), or the terms need more than 120 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the figure, up to 32 characters.', max: 32 },
      { kind: 'figure', name: 'figure', required: true, hint: 'The offer: value up to 8 characters (such as "40%"), label up to 40.', max: 8, labelMax: 40 },
      { kind: 'text', name: 'title', required: true, hint: 'What the offer is for, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'text', name: 'body', required: false, hint: 'The terms in one or two sentences, up to 120 characters.', max: 120, role: 'lead' },
      { kind: 'text', name: 'cta', required: false, hint: 'The call to action, up to 24 characters.', max: 24 },
      { kind: 'text', name: 'footer', required: false, hint: 'Fine print, up to 90 characters.', max: 90, role: 'small' },
    ],
    build(c) {
      const figure = c.figures('figure', { role: 'hero', labelRole: 'heading', colour: colour('accent'), labelColour: colour('ink') });
      return root(c, [
        c.text('kicker', 'label', { colour: colour('muted') }),
        body('offer', [
          ...figure,
          c.text('title', 'title'),
          c.text('body', 'lead', { colour: colour('muted') }),
        ], { 'justify-content': 'center', gap: px(28) }),
        line('foot', [button(c, 'cta'), c.text('footer', 'small', { colour: colour('muted') })], 32, { 'align-items': 'center', 'justify-content': 'space-between', 'flex-wrap': 'wrap' }),
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'poster-quote', family: 'poster', sizes: ['poster'], defaultSize: 'poster', density: 'open',
    purpose: 'A quotation poster: the words set very large, with who said them beneath.',
    avoidWhen: 'The quotation is longer than 110 characters, or the poster needs the event details.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the words, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'quote', required: true, hint: 'The words quoted, up to 110 characters, without quotation marks.', max: 110, role: 'hero' },
      { kind: 'text', name: 'attribution', required: false, hint: 'Who said it, up to 60 characters.', max: 60, role: 'heading' },
      { kind: 'text', name: 'role', required: false, hint: 'Their role, up to 60 characters.', max: 60, role: 'lead' },
    ],
    build(c) {
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        body('words', [
          c.text('quote', 'hero'),
          bar('rule', '160px', c.theme.weight.heavy),
          c.text('attribution', 'heading'),
          c.text('role', 'lead', { colour: colour('muted') }),
        ], { 'justify-content': 'center', gap: px(32) }),
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'poster-agenda', family: 'poster', sizes: ['poster'], defaultSize: 'poster', density: 'dense',
    purpose: 'A programme poster: a title at the top and three to six numbered items down the page, each with a rule.',
    avoidWhen: 'There are fewer than three items (use poster-offer), or each item needs more than 40 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The programme title, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'list', name: 'items', required: true, hint: 'Three to six items, up to 40 characters each.', max: 40, items: [3, 6] },
      { kind: 'text', name: 'footer', required: false, hint: 'Where and when, up to 80 characters.', max: 80, role: 'lead' },
    ],
    build(c) {
      const items = c.list('items', 'heading', { colour: colour('ink') });
      const rows = items.map((item, i) => group(`item-${i}`, { display: 'flex', 'flex-direction': 'row', gap: px(28), 'align-items': 'baseline', 'padding': `${px(22)} 0`, 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}` }, [
        words(`number-${i}`, 'heading', String(i + 1).padStart(2, '0'), c.theme, c.scale, 0, { colour: colour('accent') }),
        item,
      ]));
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'title'),
        body('list', [group('items', stack(0), rows.filter(Boolean))], { 'justify-content': 'center' }),
        footer('foot', c.text('footer', 'lead', { colour: colour('muted') }), undefined),
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'poster-picture', family: 'poster', sizes: ['poster'], defaultSize: 'poster', density: 'open',
    purpose: 'A picture poster: a picture fills the upper part, a short title and a line of text sit below it.',
    avoidWhen: 'There is no picture (the title then carries the poster alone, which is poster-quote or poster-event).',
    slots: [
      { kind: 'picture', name: 'picture', required: false, hint: 'The main picture, shown across the top. Give it alt text.' },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 50 characters.', max: 50, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'One line under the title, up to 120 characters.', max: 120, role: 'lead' },
      { kind: 'text', name: 'cta', required: false, hint: 'The call to action, up to 24 characters.', max: 24 },
    ],
    build(c) {
      const picture = c.picture('picture', { id: 'picture', position: 'center 40%' });
      const top = picture ? group('visual', { height: px(c.size.h * 0.58), display: 'flex', 'flex-shrink': '0', margin: `0 ${px(-c.size.margin)}`, 'margin-top': px(-c.size.margin) }, [picture]) : undefined;
      return root(c, [
        top,
        body('text', [
          c.text('title', 'title'),
          c.text('lead', 'lead', { colour: colour('muted') }),
        ], { 'justify-content': 'center', gap: px(24) }),
        footer('foot', button(c, 'cta'), undefined),
      ], { pad: [0, c.size.margin], justify: 'space-between', gap: c.size.gutter });
    },
  }),
];

