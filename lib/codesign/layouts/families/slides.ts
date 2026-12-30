/** Slides: 1280 by 720. Seventeen layouts for a deck, from cover to the ask. Each composition closes up when an optional slot is empty. */
import { colour, el, grid, group, px, stack, token, words } from '../build';
import type { Layout } from '../types';
import { bar, body, col, defineLayout, footer, line, root, withStyle } from './common';

const sizes = ['slide'] as const;

export const SLIDE_LAYOUTS: Layout[] = [
  defineLayout({
    id: 'slide-cover-split', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open',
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
    id: 'slide-cover-centre', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open',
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
    id: 'slide-cover-bleed', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open',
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
    id: 'slide-section', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open',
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
    id: 'slide-statement', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open',
    purpose: 'One big sentence that makes the point of the deck, alone on the board.',
    avoidWhen: 'The sentence is longer than 90 characters, or the slide needs evidence on it.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the sentence.', max: 32 },
      { kind: 'text', name: 'statement', required: true, hint: 'One sentence, up to 90 characters.', max: 90 },
      { kind: 'text', name: 'source', required: false, hint: 'Where the claim comes from, up to 60 characters.', max: 60 },
    ],
    build(c) {
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        body('statement', [
          c.text('statement', 'title'),
          c.text('source', 'small', { colour: colour('muted') }),
        ], { gap: px(36), 'max-width': '1000px' }),
      ]);
    },
  }),

  defineLayout({
    id: 'slide-big-number', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open',
    purpose: 'One number, very large, with its label and what it means in one sentence.',
    avoidWhen: 'There are two or more numbers to compare (use slide-three-numbers), or the number needs a chart.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the number.', max: 32 },
      { kind: 'figure', name: 'figure', required: true, hint: 'The number and its label, such as value "14" and label "paying farms".', max: 10, labelMax: 40 },
      { kind: 'text', name: 'takeaway', required: false, hint: 'What the number means, up to 120 characters.', max: 120 },
      { kind: 'text', name: 'source', required: false, hint: 'Where the number comes from.', max: 60 },
    ],
    build(c) {
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        body('figure-block', [
          ...c.figures('figure', { colour: colour('ink'), labelRole: 'lead', labelColour: colour('ink') }),
          c.text('takeaway', 'body', { colour: colour('muted') }),
        ], { gap: px(28) }),
        footer('foot', c.text('source', 'small', { colour: colour('muted') }), undefined),
      ]);
    },
  }),

  defineLayout({
    id: 'slide-three-numbers', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense',
    purpose: 'Two to four numbers side by side, each with a label, under one title.',
    avoidWhen: 'There is only one number (slide-big-number), or the labels are longer than 40 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'What the numbers show, up to 70 characters.', max: 70 },
      { kind: 'figure', name: 'figures', required: true, hint: 'Two to four figures: value (up to 8 characters) and label (up to 40).', max: 8, labelMax: 40, items: [2, 4] },
      { kind: 'text', name: 'note', required: false, hint: 'A note under the numbers, up to 140 characters.', max: 140 },
    ],
    build(c) {
      const figures = c.figures('figures', { role: 'title', labelRole: 'body', colour: colour('ink'), labelColour: colour('muted') });
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        body('block', [
          c.text('title', 'heading'),
          figures.length ? group('figures', grid(`repeat(${figures.length}, minmax(0, 1fr))`, c.size.gutter * 2), figures) : undefined,
        ], { gap: px(56) }),
        footer('foot', c.text('note', 'small', { colour: colour('muted') }), undefined),
      ]);
    },
  }),

  defineLayout({
    id: 'slide-comparison', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense',
    purpose: 'Two options side by side, each with its own heading and two or three points.',
    avoidWhen: 'There are more than two options, or the options cannot be read as a pair.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'What is being compared, up to 50 characters.', max: 50 },
      { kind: 'text', name: 'left_heading', required: true, hint: 'The first option, up to 30 characters.', max: 30 },
      { kind: 'list', name: 'left_points', required: true, hint: 'Two or three points for the first option, up to 50 characters each.', max: 50, items: [2, 3] },
      { kind: 'text', name: 'right_heading', required: true, hint: 'The second option, up to 30 characters.', max: 30 },
      { kind: 'list', name: 'right_points', required: true, hint: 'Two or three points for the second option, up to 50 characters each.', max: 50, items: [2, 3] },
    ],
    build(c) {
      const side = (prefix: string, accent: string) => col(prefix, [
        c.text(`${prefix}_heading`, 'heading', { colour: accent }),
        ...c.list(`${prefix}_points`, 'body', { colour: colour('ink') }),
      ], 22, { 'border-top': `${c.theme.weight.heavy}px solid ${accent}`, 'padding-top': px(28), flex: '1 1 0', 'min-width': '0' });
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        body('block', [
          c.text('title', 'heading'),
          line('pair', [side('left', colour('ink')), side('right', colour('accent'))], c.size.gutter * 3, { 'align-items': 'flex-start' }),
        ], { gap: px(56) }),
      ]);
    },
  }),

  defineLayout({
    id: 'slide-timeline', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense',
    purpose: 'Three to five dated steps in order, along one line.',
    avoidWhen: 'The steps have no dates or order, or there are more than five (use slide-process).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'What the timeline covers, up to 70 characters.', max: 70 },
      { kind: 'figure', name: 'steps', required: true, hint: 'Three to five steps: value is the date (up to 10 characters), label is the milestone (up to 40).', max: 10, labelMax: 40, items: [3, 5] },
    ],
    build(c) {
      const steps = c.figures('steps', { role: 'heading', labelRole: 'body', colour: colour('accent'), labelColour: colour('ink') });
      const cells = steps.map((s) => withStyle(s, { 'border-top': `${c.theme.weight.heavy}px solid ${colour('accent')}`, 'padding-top': px(28) }));
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        body('block', [
          c.text('title', 'heading'),
          cells.length ? group('steps', grid(`repeat(${cells.length}, minmax(0, 1fr))`, c.size.gutter), cells) : undefined,
        ], { gap: px(64) }),
      ]);
    },
  }),

  defineLayout({
    id: 'slide-process', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense',
    purpose: 'Three to five steps of a process, each numbered and with one line of what happens.',
    avoidWhen: 'The steps have dates (use slide-timeline), or each step needs more than 60 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'What the process does, up to 50 characters.', max: 50 },
      { kind: 'list', name: 'steps', required: true, hint: 'Three to five steps, each up to 60 characters.', max: 60, items: [3, 5] },
    ],
    build(c) {
      const items = c.list('steps', 'body', { colour: colour('ink') });
      const cells = items.map((item, i) => group(`step-${i}`, stack(20, { 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(28), flex: '1 1 0', 'min-width': '0' }), [
        words(`step-no-${i}`, 'title', String(i + 1).padStart(2, '0'), c.theme, c.scale, 0, { colour: colour('accent'), id: `step-no-${i}` }),
        item,
      ]));
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        body('block', [
          c.text('title', 'heading'),
          line('steps', cells, c.size.gutter * 2, { 'align-items': 'flex-start' }),
        ], { gap: px(64) }),
      ]);
    },
  }),

  defineLayout({
    id: 'slide-quote', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open',
    purpose: 'One quotation, large, with who said it.',
    avoidWhen: 'The quotation is longer than 150 characters, or it needs a surrounding argument.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the quotation.', max: 32 },
      { kind: 'text', name: 'quote', required: true, hint: 'The words quoted, without quotation marks, up to 150 characters.', max: 150 },
      { kind: 'text', name: 'attribution', required: false, hint: 'Who said it, up to 60 characters.', max: 60 },
      { kind: 'text', name: 'role', required: false, hint: 'Their role or company, up to 60 characters.', max: 60 },
    ],
    build(c) {
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        body('quote-block', [
          c.text('quote', 'quote'),
          line('by', [
            c.text('attribution', 'body', { colour: colour('accent') }),
            c.text('role', 'small', { colour: colour('muted') }),
          ], 16, { 'align-items': 'baseline', 'flex-wrap': 'wrap' }),
        ], { gap: px(32), 'max-width': '1040px' }),
      ]);
    },
  }),

  defineLayout({
    id: 'slide-picture-text-a', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open',
    purpose: 'A full-height picture on the left, a title and a short body on the right.',
    avoidWhen: 'There is no picture (the text then takes the whole board), or the body needs more than 180 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 50 characters.', max: 50 },
      { kind: 'text', name: 'body', required: false, hint: 'Two or three sentences, up to 180 characters.', max: 180 },
      { kind: 'picture', name: 'picture', required: false, hint: 'A picture for the left half. Give it alt text.' },
    ],
    build(c) {
      const picture = c.picture('picture', { id: 'picture' });
      const text = group('text', stack(28, { 'justify-content': 'center', flex: '1 1 0', 'min-width': '0', padding: `0 ${px(c.size.margin)}` }), [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading'),
        bar('rule', '72px', c.theme.weight.heavy),
        c.text('body', 'lead', { colour: colour('muted') }),
      ]);
      const visual = picture ? group('visual', { flex: '0 0 50%', display: 'flex', 'min-height': '0' }, [picture]) : undefined;
      return root(c, [visual, text], { pad: 0, direction: 'row', justify: 'flex-start', align: 'stretch', gap: 0 });
    },
  }),

  defineLayout({
    id: 'slide-picture-text-b', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open',
    purpose: 'A wide picture across the top, with a title and up to three points beneath.',
    avoidWhen: 'There is no picture (the points then stand alone), or there are more than three points.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 40 characters.', max: 40 },
      { kind: 'list', name: 'points', required: false, hint: 'Up to three points, up to 70 characters each.', max: 70, items: [1, 3] },
      { kind: 'picture', name: 'picture', required: false, hint: 'A wide picture across the top. Give it alt text.' },
    ],
    build(c) {
      const picture = c.picture('picture', { id: 'picture', position: 'center 35%' });
      const top = picture ? group('visual', { height: px(c.size.h * 0.36), display: 'flex', 'flex-shrink': '0' }, [picture]) : undefined;
      const points = c.list('points', 'body', { colour: colour('ink') });
      const pointBox = points.length ? group('points', stack(18, { 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(20) }), points) : undefined;
      const text = group('text', stack(32, { 'justify-content': 'center', flex: '1 1 auto', padding: `${px(c.size.gutter)} ${px(c.size.margin)}` }), [
        c.text('title', 'title'),
        pointBox,
      ]);
      return root(c, [top, text], { pad: 0, justify: 'flex-start', gap: 0 });
    },
  }),

  defineLayout({
    id: 'slide-chart-takeaway', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense',
    purpose: 'A chart drawn from numbers, with the one thing it shows stated beside it.',
    avoidWhen: 'There are no numbers to draw, or more than 8 bars (use slide-table).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'takeaway', required: true, hint: 'The one thing the chart shows, up to 70 characters.', max: 70 },
      { kind: 'text', name: 'note', required: false, hint: 'Two sentences that explain it, up to 180 characters.', max: 180 },
      { kind: 'chart', name: 'chart', required: true, hint: 'Bars, a line or a donut: labels (up to 18 characters) and numbers, 2 to 8 points.', points: [2, 8] },
      { kind: 'text', name: 'source', required: false, hint: 'Where the numbers come from.', max: 60 },
    ],
    build(c) {
      const chart = c.chart('chart', { id: 'chart', width: 660, height: 340, colours: [colour('chart-1')] });
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        line('main', [
          col('takeaway', [c.text('takeaway', 'heading'), c.text('note', 'body', { colour: colour('muted') })], 24, { flex: '0 0 380px' }),
          chart,
        ], 64, { 'align-items': 'flex-end', flex: '1 1 auto' }),
        footer('foot', c.text('source', 'small', { colour: colour('muted') }), undefined),
      ], { justify: 'flex-start', gap: 48 });
    },
  }),

  defineLayout({
    id: 'slide-table', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense',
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
    id: 'slide-team', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open',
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

  defineLayout({
    id: 'slide-closing-ask', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open',
    purpose: 'The last slide: the ask in one line, the next steps, and how to reach you.',
    avoidWhen: 'There is no ask, or the next steps are unknown (end on slide-statement instead).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the ask, such as "The ask".', max: 32 },
      { kind: 'text', name: 'ask', required: true, hint: 'The ask in one sentence, up to 36 characters.', max: 36 },
      { kind: 'list', name: 'next', required: false, hint: 'Two to three next steps, up to 40 characters each.', max: 40, items: [2, 3] },
      { kind: 'text', name: 'contact', required: false, hint: 'How to reach you, up to 60 characters.', max: 60 },
      { kind: 'text', name: 'thanks', required: false, hint: 'A closing word such as "Thank you", up to 18 characters.', max: 18 },
    ],
    build(c) {
      const next = c.list('next', 'lead', { colour: colour('ink') });
      const nextBox = next.length ? group('next', stack(14, { 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(24) }), next) : undefined;
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        body('ask-block', [
          c.text('ask', 'title'),
          bar('rule', '96px', c.theme.weight.heavy),
          nextBox,
        ], { gap: px(32), 'justify-content': 'flex-end' }),
        footer('foot', c.text('contact', 'small', { colour: colour('muted') }), c.text('thanks', 'heading')),
      ]);
    },
  }),
];
