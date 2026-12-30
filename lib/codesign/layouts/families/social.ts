/** Social pictures: square 1080, story 1080 by 1920 and wide 1200 by 630. Each layout is recomposed for its size, not scaled. */
import { colour, grid, group, px, stack } from '../build';
import { body, col, defineLayout, footer, root } from './common';

const SOCIAL = ['square', 'story', 'wide'] as const;

export const SOCIAL_LAYOUTS = [
  defineLayout({
    id: 'social-quote', family: 'social', sizes: [...SOCIAL], defaultSize: 'square', density: 'open',
    purpose: 'A quotation for a feed: the words large in the middle, with who said them.',
    avoidWhen: 'The quotation is longer than 130 characters, or it needs context a feed reader will not have.',
    slots: [
      { kind: 'text', name: 'quote', required: true, hint: 'The words quoted, up to 130 characters, without quotation marks.', max: 130, role: 'title' },
      { kind: 'text', name: 'attribution', required: false, hint: 'Who said it, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'text', name: 'role', required: false, hint: 'Their role, up to 50 characters.', max: 50, role: 'small' },
    ],
    build(c) {
      const key = c.size.key;
      const attribution = col('by', [c.text('attribution', 'heading', { colour: colour('accent') }), c.text('role', 'small', { colour: colour('muted') })], 8);
      if (key === 'wide') {
        return root(c, [
          col('words', [c.text('quote', 'heading')], 0, { flex: '1 1 0' }),
          col('by-col', [attribution], 0, { flex: '0 0 300px', 'padding-left': px(40), 'border-left': `${c.theme.weight.rule}px solid ${colour('accent')}` }),
        ], { direction: 'row', justify: 'space-between', align: 'center', gap: 40 });
      }
      if (key === 'story') {
        return root(c, [
          body('words', [c.text('quote', 'title')], { 'justify-content': 'center' }),
          footer('by', attribution, undefined),
        ], { justify: 'flex-start', gap: 0 });
      }
      return root(c, [
        body('words', [c.text('quote', 'title'), attribution], { 'justify-content': 'center', gap: px(48) }),
      ], { justify: 'center' });
    },
  }),

  defineLayout({
    id: 'social-stat', family: 'social', sizes: [...SOCIAL], defaultSize: 'square', density: 'open',
    purpose: 'One number for a feed, with what it means beside or under it.',
    avoidWhen: 'There are several numbers to compare (use a carousel of slides), or the takeaway runs past 90 characters.',
    slots: [
      { kind: 'figure', name: 'figure', numeric: true, required: true, hint: 'The number: value up to 8 characters, label up to 40.', max: 8, labelMax: 40 },
      { kind: 'text', name: 'takeaway', required: false, hint: 'What the number means, up to 90 characters.', max: 90, role: 'lead' },
      { kind: 'text', name: 'source', required: false, hint: 'Where the number comes from, up to 50 characters.', max: 50, role: 'small' },
    ],
    build(c) {
      const key = c.size.key;
      const figure = c.figures('figure', { role: 'hero', labelRole: 'heading', colour: colour('accent'), labelColour: colour('ink') });
      const note = col('note', [c.text('takeaway', 'lead', { colour: colour('muted') }), c.text('source', 'small', { colour: colour('muted') })], 12);
      if (key === 'wide') {
        return root(c, [
          col('figure-col', figure, 6, { flex: '0 0 420px' }),
          col('note-col', [note], 0, { flex: '1 1 0' }),
        ], { direction: 'row', justify: 'space-between', align: 'center', gap: 40 });
      }
      if (key === 'story') {
        return root(c, [
          body('figure-block', figure, { 'justify-content': 'flex-start', 'padding-top': px(c.size.h * 0.16) }),
          body('note-block', [note], { 'justify-content': 'flex-end' }),
        ], { justify: 'space-between', gap: 0 });
      }
      return root(c, [
        body('figure-block', figure, { gap: px(12) }),
        footer('foot', c.text('takeaway', 'lead', { colour: colour('muted') }), c.text('source', 'small', { colour: colour('muted') })),
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'social-announce', family: 'social', sizes: [...SOCIAL], defaultSize: 'square', density: 'open',
    purpose: 'An announcement for a feed: a title, a line of detail, a call to action and, if there is one, a picture.',
    avoidWhen: 'The title is longer than 60 characters, or there are several announcements (use social-tips).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The announcement, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'One line of detail, up to 110 characters.', max: 110, role: 'lead' },
      { kind: 'text', name: 'cta', required: false, hint: 'The call to action, up to 24 characters.', max: 24, role: 'heading' },
      { kind: 'picture', name: 'picture', required: false, hint: 'An optional picture. Give it alt text.' },
    ],
    build(c) {
      const key = c.size.key;
      const picture = c.picture('picture', { id: 'picture' });
      const words = [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', key === 'story' ? 'title' : 'heading'),
        c.text('lead', 'lead', { colour: colour('muted') }),
        c.text('cta', 'heading', { colour: colour('accent') }),
      ];
      if (key === 'wide') {
        return root(c, [
          col('words', words, 14, { flex: '1 1 0', 'justify-content': 'center', 'min-width': '0', padding: `${px(c.size.margin)} ${px(c.size.gutter)} ${px(c.size.margin)} ${px(c.size.margin)}` }),
          picture ? group('visual', { flex: '0 0 46%', display: 'flex', 'min-height': '0' }, [picture]) : undefined,
        ], { direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0, pad: 0 });
      }
      if (key === 'story') {
        return root(c, [
          picture ? group('visual', { height: px(c.size.h * 0.46), display: 'flex', 'flex-shrink': '0', margin: `0 ${px(-c.size.margin)}`, 'margin-top': px(-c.size.margin) }, [picture]) : undefined,
          body('words', words, { 'justify-content': 'center', gap: px(24) }),
        ], { justify: 'flex-start', gap: c.size.gutter });
      }
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        body('words', words.slice(1), { 'justify-content': 'center', gap: px(24) }),
        picture ? group('visual', { height: px(c.size.h * 0.2), display: 'flex', 'flex-shrink': '0' }, [picture]) : undefined,
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'social-tips', family: 'social', sizes: [...SOCIAL], defaultSize: 'square', density: 'dense',
    purpose: 'A list of two to four tips for a feed, each set as its own short block.',
    avoidWhen: 'There are more than four tips, or a tip needs more than 50 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'list', name: 'bullets', required: true, hint: 'Two to four tips, up to 40 characters each.', max: 40, items: [2, 4] },
    ],
    build(c) {
      const key = c.size.key;
      const tips = c.list('bullets', key === 'wide' ? 'lead' : 'heading', { colour: colour('ink') });
      const cells = tips.map((t, i) => group(`tip-${i}`, stack(12, { 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(18), 'min-width': '0' }), [t]));
      const cols = key === 'wide' ? cells.length : 1;
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', key === 'story' ? 'title' : 'heading'),
        body('tips', [group('grid', grid(`repeat(${Math.max(1, cols)}, minmax(0, 1fr))`, c.size.gutter * 1.5, { 'row-gap': px(c.size.gutter), flex: '1 1 auto', 'align-content': 'space-evenly' }), cells)], { 'justify-content': 'center' }),
      ], { justify: 'space-between', gap: c.size.gutter });
    },
  }),
];

