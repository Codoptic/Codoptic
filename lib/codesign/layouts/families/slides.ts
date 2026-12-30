/** Slides: 1280 by 720. The classic covers, a section divider, a table and a team. The designed compositions are in slides-designed.ts. Each composition closes up when an optional slot is empty. */
import { colour, el, grid, group, px, stack, token, words } from '../build';
import type { Layout } from '../types';
import { bar, body, col, defineLayout, footer, line, root } from './common';

const sizes = ['slide'] as const;

export const SLIDE_LAYOUTS: Layout[] = [
  defineLayout({
    id: 'slide-cover-split', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'paper',
    purpose: 'Opening slide: a title with one picture beside it. Without a picture it becomes a typographic cover.',
    avoidWhen: 'The title is longer than 40 characters, or the deck needs no opening picture (use slide-cover-centre).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label above the title, such as the company or event.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The deck title, up to 40 characters.', max: 40 },
      { kind: 'text', name: 'subtitle', required: false, hint: 'One line under the title, up to 90 characters.', max: 90 },
      { kind: 'text', name: 'meta', required: false, hint: 'Date, presenter or place, in a few words.', max: 60 },
      { kind: 'picture', name: 'picture', required: false, hint: 'An optional picture for the right half. Give it alt text.' },
    ],
    build(c) {
      const picture = c.picture('picture', { id: 'picture' });
      const text = col('text', [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'title'),
        bar('rule', '96px', c.theme.weight.heavy),
        c.text('subtitle', 'lead', { colour: colour('muted') }),
      ], 28, { 'justify-content': 'center', flex: '1 1 0', 'min-width': '0' });
      const visual = picture ? group('visual', { flex: '0 0 44%', display: 'flex', 'min-height': '0' }, [picture]) : undefined;
      return root(c, [
        line('body', [text, visual], c.size.gutter * 2, { flex: '1 1 auto', 'min-height': '0', 'align-items': 'stretch' }),
        footer('foot', c.text('meta', 'small', { colour: colour('muted') }), undefined),
      ]);
    },
  }),

  defineLayout({
    id: 'slide-cover-centre', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'paper',
    purpose: 'Opening slide with a large centred title and no picture: the words carry it.',
    avoidWhen: 'The title is longer than 30 characters, or a picture must lead the opening.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The deck title, up to 30 characters.', max: 30 },
      { kind: 'text', name: 'subtitle', required: false, hint: 'One line under the title, up to 90 characters.', max: 90 },
      { kind: 'text', name: 'meta', required: false, hint: 'Date, presenter or place.', max: 60 },
    ],
    build(c) {
      return root(c, [
        body('centre', [
          c.text('kicker', 'label', { colour: colour('accent'), align: 'center' }),
          c.text('title', 'hero', { align: 'center' }),
          bar('rule', '120px', c.theme.weight.heavy),
          c.text('subtitle', 'lead', { colour: colour('muted'), align: 'center' }),
        ], { 'align-items': 'center', gap: px(24) }),
        line('foot', [c.text('meta', 'small', { colour: colour('muted'), align: 'center' })], 0, { 'justify-content': 'center' }),
      ]);
    },
  }),

  defineLayout({
    id: 'slide-cover-bleed', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'accent',
    purpose: 'Opening slide on a full field of the accent colour, with a large short title at the foot.',
    avoidWhen: 'The title is longer than 30 characters, or the audience expects a neutral page.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The deck title, up to 30 characters.', max: 30 },
      { kind: 'text', name: 'subtitle', required: false, hint: 'One line, up to 90 characters.', max: 90 },
      { kind: 'text', name: 'meta', required: false, hint: 'Date, presenter or place.', max: 60 },
    ],
    build(c) {
      const on = colour('on-accent');
      return root(c, [
        c.text('kicker', 'label', { colour: on }),
        body('title-block', [
          c.text('title', 'title', { colour: on }),
          c.text('subtitle', 'lead', { colour: on }),
        ], { 'justify-content': 'flex-end', gap: px(28) }),
        footer('foot', c.text('meta', 'small', { colour: on }), undefined),
      ], { paper: 'accent', ink: 'on-accent' });
    },
  }),

  defineLayout({
    id: 'slide-section', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'paper',
    purpose: 'A section divider: a large number and one title, with a line to say what the section covers.',
    avoidWhen: 'The section has no title, or the deck would need a divider on every other slide.',
    slots: [
      { kind: 'text', name: 'index', required: false, hint: 'The section number, such as "02". Two characters.', max: 4 },
      { kind: 'text', name: 'title', required: true, hint: 'The section title, up to 40 characters.', max: 40 },
      { kind: 'text', name: 'lead', required: false, hint: 'One line on what the section covers, up to 140 characters.', max: 140 },
    ],
    build(c) {
      return root(c, [
        c.text('index', 'figure', { colour: colour('accent') }),
        body('lower', [
          c.text('title', 'title'),
          bar('rule', '96px', c.theme.weight.heavy),
          c.text('lead', 'lead', { colour: colour('muted') }),
        ], { 'justify-content': 'flex-end', gap: px(28) }),
      ]);
    },
  }),

  defineLayout({
    id: 'slide-table', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'A plain table of two to five rows, with a title saying what to see in it.',
    avoidWhen: 'The data is a single series (use a chart), or there are more than five rows.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'What the table shows, up to 70 characters.', max: 70 },
      { kind: 'table', name: 'table', required: true, hint: 'Columns (2 to 5) and rows (2 to 5). Each cell up to 22 characters.', columns: [2, 5], rows: [2, 5], max: 22 },
      { kind: 'text', name: 'source', required: false, hint: 'Where the numbers come from.', max: 60 },
    ],
    build(c) {
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading'),
        c.table('table', { id: 'table', extra: { 'max-width': '100%' } }),
        footer('foot', c.text('source', 'small', { colour: colour('muted') }), undefined),
      ], { justify: 'flex-start', gap: 40 });
    },
  }),

  defineLayout({
    id: 'slide-team', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'paper',
    purpose: 'Two to four people, each with an initial badge, a name and a role, in a grid.',
    avoidWhen: 'There are more than four people (use a table), or the slide is about the product.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 60 characters.', max: 60 },
      { kind: 'figure', name: 'people', required: true, hint: 'Two to four people: value is the name (up to 20 characters), label the role (up to 36).', max: 20, labelMax: 36, items: [2, 4] },
    ],
    build(c) {
      const people = (c.content.people as Array<{ value: string; label: string }> | undefined) ?? [];
      const columns = people.length >= 3 ? 2 : people.length;
      const cards = people.map((p, i) => {
        // The initials come from the name the caller gave, so nothing is invented.
        const initials = p.value.split(/\s+/).map((w) => w.charAt(0)).slice(0, 2).join('').toUpperCase();
        const badge = el(`person-${i}-badge`, 'div', {
          width: px(104), height: px(104), 'border-radius': px(999), background: colour('accent'), color: colour('on-accent'),
          display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0',
          'font-family': token('font-display'), 'font-size': px(c.scale.heading.size * 1.2), 'font-weight': '600',
        }, [{ text: initials }]);
        const name = words(`person-${i}-name`, 'heading', p.value, c.theme, c.scale, c.steps.people ?? 0, { colour: colour('ink') });
        const role = words(`person-${i}-role`, 'lead', p.label, c.theme, c.scale, 0, { colour: colour('muted') });
        return group(`person-${i}`, { display: 'flex', 'flex-direction': 'row', gap: px(24), 'align-items': 'center' }, [
          badge,
          group(`person-${i}-text`, stack(8, { 'min-width': '0' }), [name, role]),
        ]);
      });
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading'),
        people.length ? group('people', grid(`repeat(${columns}, minmax(0, 1fr))`, c.size.gutter * 2, { 'row-gap': px(c.size.gutter * 2) }), cards) : undefined,
      ], { justify: 'flex-start', gap: 56 });
    },
  }),
];
