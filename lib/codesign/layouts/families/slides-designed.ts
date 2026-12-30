/**
 * Designed slide compositions: each one is a different layout at a glance (a colour edge, a picture band, uneven cards,
 * a dark metric, a chart with a sentence, steps with icons, a split, a quote with initials, numbered rows, a closing action).
 * They use the drawing parts (icons, sparklines) and the theme's colour tokens only. Every optional region closes
 * up when its words are missing, through group().
 */
import { el, colour, group, px, stack, token } from '../build';
import type { ChartData, Layout } from '../types';
import { icon, placeholder, sparkline } from '../parts';
import { bar, body, defineLayout, root } from './common';
import type { DesignElement } from '../../types';

const sizes = ['slide'] as const;
const W = 1280;
const M = 64;

/** A container that closes up when all of its children are missing. */
function region(id: string, style: Record<string, string>, children: Array<DesignElement | undefined | false | null>): DesignElement | undefined {
  return group(id, style, children);
}

/** Words set by hand, in a theme font and colour, for the few places a role size is not enough. */
function words(id: string, face: 'font-sans' | 'font-display', size: number, colourName: string, text: string, extra: Record<string, string> = {}): DesignElement {
  return el(id, 'p', { 'font-family': token(face), 'font-size': px(size), color: colour(colourName), margin: '0', 'line-height': '1.35', ...extra }, [{ text }]);
}

/** The same element with its text colour set, for words that sit on a coloured half. */
function inColour(e: DesignElement | undefined, colourValue: string): DesignElement | undefined {
  return e ? { ...e, style: { ...e.style, color: colourValue } } : undefined;
}

export const SLIDE_DESIGNED_LAYOUTS: Layout[] = [
  defineLayout({
    id: 'slide-colour-edge', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'split',
    purpose: 'Opening or section slide: a block of colour covers the left two fifths and the title runs across its edge.',
    avoidWhen: 'The title is longer than 32 characters, or the slide has a table or chart to show.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label on the colour, such as the event or team.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 32 characters. It runs across the colour edge.', max: 32 },
      { kind: 'text', name: 'lead', required: false, hint: 'One line under the title, up to 120 characters.', max: 120 },
      { kind: 'text', name: 'meta', required: false, hint: 'Date, presenter or place, in a few words.', max: 60 },
    ],
    build(c) {
      // The colour block is always drawn, even with no words on it, because the title edge depends on it.
      const fieldWords = [
        c.text('kicker', 'label', { colour: colour('on-accent') }),
        c.text('meta', 'small', { colour: colour('on-accent') }),
      ].filter((k): k is DesignElement => Boolean(k));
      const field = el('field', 'div', { flex: '0 0 40%', background: colour('accent'), display: fieldWords.length ? 'flex' : 'block', 'flex-direction': 'column', 'justify-content': 'space-between', padding: px(M), 'box-sizing': 'border-box' }, fieldWords);
      const text = region('text', { flex: '1 1 0', display: 'flex', 'flex-direction': 'column', 'justify-content': 'center', 'min-width': '0', padding: px(M), 'box-sizing': 'border-box', gap: px(28) }, [
        c.text('title', 'title', { extra: { 'margin-left': `-${px(W * 0.14)}`, background: colour('paper'), 'align-self': 'flex-start', padding: '0 0.2em' } }),
        c.text('lead', 'lead', { colour: colour('muted') }),
      ]);
      return root(c, [region('split', { display: 'flex', 'flex-direction': 'row', flex: '1 1 auto', 'min-height': '0' }, [field, text])], { pad: 0, gap: 0, justify: 'flex-start' });
    },
  }),

  defineLayout({
    id: 'slide-giant-word', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'paper',
    purpose: 'One word or number set very large across the board, with a small caption under it.',
    avoidWhen: 'The word is longer than 7 characters, or the audience needs the word to be read as a full sentence.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label above the word.', max: 32 },
      { kind: 'text', name: 'word', required: true, hint: 'One word or a short number, up to 7 characters. It is set very large.', max: 7 },
      { kind: 'text', name: 'caption', required: false, hint: 'A small caption under the word, up to 80 characters.', max: 80 },
    ],
    build(c) {
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        region('word', { 'white-space': 'nowrap' }, [
          c.text('word', 'hero', { extra: { 'font-size': px(220), 'line-height': '1.12', 'white-space': 'nowrap' } }),
        ]),
        region('foot', { display: 'flex', 'justify-content': 'flex-end' }, [c.text('caption', 'small', { colour: colour('muted'), align: 'right' })]),
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'slide-picture-band', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'picture',
    purpose: 'A full picture across the whole slide with the words on a calm band along the foot.',
    avoidWhen: 'There is no picture to show, or the words run past two lines.',
    slots: [
      { kind: 'picture', name: 'picture', required: false, hint: 'The full-width picture. Give it alt text. Without one, a quiet pattern holds the place.' },
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label on the band.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The title on the band, up to 60 characters.', max: 60 },
      { kind: 'text', name: 'lead', required: false, hint: 'One line on the band, up to 120 characters.', max: 120 },
    ],
    build(c) {
      const picture = c.picture('picture', { id: 'picture', position: 'center 40%' }) ?? placeholder('picture', c.size.w, Math.round(c.size.h * 0.6));
      const band = region('band', { background: colour('surface'), padding: `${px(M * 0.6)} ${px(M)}`, 'box-sizing': 'border-box', display: 'flex', 'flex-direction': 'column', gap: px(12) }, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading'),
        c.text('lead', 'lead', { colour: colour('muted') }),
      ]);
      return root(c, [
        region('pic', { flex: '1 1 0', 'min-height': '0', display: 'flex' }, [picture]),
        band,
      ], { pad: 0, gap: 0, justify: 'flex-start' });
    },
  }),

  defineLayout({
    id: 'slide-card-grid', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'Four or five cards in an uneven grid: one large, two small and one tall, each with its own words or picture.',
    avoidWhen: 'The cards would hold more than about 30 words each, or the slide is a single idea.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The slide title, up to 50 characters.', max: 50 },
      { kind: 'text', name: 'large', required: true, hint: 'The large card: a sentence up to 120 characters.', max: 120 },
      { kind: 'text', name: 'small_a', required: false, hint: 'A small card: a short line, up to 50 characters.', max: 50 },
      { kind: 'text', name: 'small_b', required: false, hint: 'A second small card, up to 50 characters.', max: 50 },
      { kind: 'picture', name: 'tall', required: false, hint: 'The tall card: a picture. Give it alt text.' },
    ],
    build(c) {
      const card = (id: string, children: Array<DesignElement | undefined | false | null>, extra: Record<string, string> = {}) =>
        region(id, { background: colour('surface'), 'border-radius': px(c.theme.radius.lg), padding: px(M * 0.5), 'box-sizing': 'border-box', display: 'flex', 'flex-direction': 'column', 'justify-content': 'space-between', 'min-height': '0', overflow: 'hidden', ...extra }, children);
      const large = card('large', [c.text('large', 'heading')], { 'grid-column': '1 / span 2', 'grid-row': '1' });
      const smallA = card('small-a', [c.text('small_a', 'body')], { 'grid-column': '3', 'grid-row': '1' });
      const smallB = card('small-b', [c.text('small_b', 'body')], { 'grid-column': '1', 'grid-row': '2' });
      const tall = region('tall', { 'grid-column': '2 / span 2', 'grid-row': '2', 'min-height': '0', display: 'flex', 'border-radius': px(c.theme.radius.lg), overflow: 'hidden' }, [c.picture('tall', { id: 'tall-pic' })]);
      const grid = region('grid', { display: 'grid', 'grid-template-columns': 'minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr)', 'grid-template-rows': 'minmax(0, 1fr) minmax(0, 1fr)', gap: px(c.size.gutter), flex: '1 1 auto', 'min-height': '0' }, [
        large, smallA, smallB, tall,
      ]);
      return root(c, [c.text('title', 'title'), grid], { gap: 36 });
    },
  }),

  defineLayout({
    id: 'slide-dark-metric', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'ink',
    purpose: 'A dark slide with one bright number, what it means, and a sparkline of its trend.',
    avoidWhen: 'There are two numbers to compare, or the trend has fewer than three points.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the number.', max: 32 },
      { kind: 'figure', name: 'figure', numeric: true, required: true, hint: 'The number and its label, such as value "+38%" and label "repeat orders".', max: 8, labelMax: 40 },
      { kind: 'text', name: 'takeaway', required: false, hint: 'What the number means, up to 120 characters.', max: 120 },
      { kind: 'chart', name: 'trend', required: false, hint: 'Monthly values for the sparkline, three to twelve points.', points: [3, 12] },
    ],
    build(c) {
      const trend = c.content.trend as ChartData | undefined;
      const spark = trend ? sparkline('spark', trend.values, 1136, 110, { colourName: 'accent-3', weight: 6 }) : undefined;
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent-3') }),
        body('figure-block', [
          ...c.figures('figure', { role: 'title', colour: colour('accent-3'), labelColour: colour('paper'), labelRole: 'lead' }),
          c.text('takeaway', 'body', { colour: colour('paper') }),
        ], { gap: px(28), 'justify-content': 'center' }),
        spark ? region('trend', { display: 'flex', 'flex-shrink': '0' }, [spark]) : undefined,
      ], { paper: 'ink', ink: 'paper', justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'slide-chart-hero', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'A chart that fills two thirds of the slide, with the takeaway as one sentence beside it.',
    avoidWhen: 'The chart has more than eight bars, or there is no single takeaway to say.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The chart title, up to 60 characters.', max: 60 },
      { kind: 'chart', name: 'chart', required: true, hint: 'The chart data: three to eight labelled values.', points: [3, 8] },
      { kind: 'text', name: 'takeaway', required: true, hint: 'One sentence that says what the chart shows, up to 130 characters.', max: 130 },
      { kind: 'text', name: 'source', required: false, hint: 'Where the figures come from.', max: 60 },
    ],
    build(c) {
      const chart = c.chart('chart', { id: 'chart', width: 720, height: 340, colours: [colour('chart-1')] });
      const side = region('side', { flex: '0 0 360px', display: 'flex', 'flex-direction': 'column', 'justify-content': 'flex-end', gap: px(20) }, [
        bar('side-rule', '64px', c.theme.weight.heavy),
        c.text('takeaway', 'lead'),
        c.text('source', 'small', { colour: colour('muted') }),
      ]);
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading'),
        region('figure-row', { display: 'flex', 'flex-direction': 'row', gap: px(56), flex: '1 1 auto', 'min-height': '0', 'align-items': 'flex-end' }, [
          region('chart-wrap', { flex: '2 1 0', display: 'flex', 'align-items': 'flex-end', 'min-width': '0' }, [chart]),
          side,
        ]),
      ], { gap: 28 });
    },
  }),

  defineLayout({
    id: 'slide-steps-icons', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'Three steps joined by one line, each with its own icon, a small number and one short sentence.',
    avoidWhen: 'There are more than four steps, or the steps have no order.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The slide title, up to 60 characters.', max: 60 },
      { kind: 'list', name: 'steps', required: true, hint: 'Three steps in order, one sentence each, up to 60 characters.', max: 60, items: [3, 3] },
    ],
    build(c) {
      const steps = (c.content.steps as string[] | undefined) ?? [];
      const icons = ['pin', 'calendar', 'check'];
      const n = Math.max(1, steps.length);
      const track = el('track', 'div', { 'grid-column': `1 / span ${n}`, 'grid-row': '1', height: px(3), background: colour('line'), 'align-self': 'center' });
      const cells: DesignElement[] = [track];
      steps.forEach((text, i) => {
        const badge = region(`step-${i}-badge`, { 'grid-column': String(i + 1), 'grid-row': '1', width: px(136), height: px(136), 'border-radius': '50%', background: colour('accent'), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'justify-self': 'start' }, [
          icon(`step-${i}-icon`, icons[i] ?? 'star', { size: 60, colourName: 'on-accent' }),
        ]);
        if (badge) cells.push(badge);
        cells.push(el(`step-${i}-text`, 'div', { 'grid-column': String(i + 1), 'grid-row': '2', display: 'flex', 'flex-direction': 'column', gap: px(12), 'padding-right': px(40), 'margin-top': px(36) }, [
          words(`step-${i}-no`, 'font-sans', c.scale.label.size, 'accent', `Step ${i + 1}`, { 'text-transform': 'uppercase', 'letter-spacing': '0.14em' }),
          words(`step-${i}-words`, 'font-sans', c.scale.lead.size, 'ink', text),
        ]));
      });
      const grid = el('steps', 'div', { display: 'grid', 'grid-template-columns': `repeat(${n}, minmax(0, 1fr))`, 'grid-template-rows': 'auto auto', 'column-gap': px(40) }, cells);
      return root(c, [c.text('title', 'heading'), body('row', [grid])], { gap: 40 });
    },
  }),

  defineLayout({
    id: 'slide-before-after', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'split',
    purpose: 'A before and an after, split down the middle in two colours, each with a heading and a short list.',
    avoidWhen: 'There is no real change to show, or each side has more than four points.',
    slots: [
      { kind: 'text', name: 'before_label', required: true, hint: 'The label for the first side, such as "Before". Up to 20 characters.', max: 20 },
      { kind: 'text', name: 'before_head', required: false, hint: 'The first side in a few words, up to 50 characters.', max: 50 },
      { kind: 'list', name: 'before_items', required: true, hint: 'Two to four points for the first side, up to 60 characters each.', max: 60, items: [2, 4] },
      { kind: 'text', name: 'after_label', required: true, hint: 'The label for the second side, such as "After". Up to 20 characters.', max: 20 },
      { kind: 'text', name: 'after_head', required: false, hint: 'The second side in a few words, up to 50 characters.', max: 50 },
      { kind: 'list', name: 'after_items', required: true, hint: 'Two to four points for the second side, up to 60 characters each.', max: 60, items: [2, 4] },
    ],
    build(c) {
      const half = (id: string, label: DesignElement | undefined, head: DesignElement | undefined, items: DesignElement[], bg: string, fg: string) =>
        region(id, { flex: '1 1 0', background: colour(bg), padding: `${px(M)} ${px(M * 0.8)}`, 'box-sizing': 'border-box', display: 'flex', 'flex-direction': 'column', gap: px(28), 'min-width': '0' }, [
          inColour(label, colour(fg)),
          inColour(head, colour(fg)),
          group(`${id}-items`, { display: 'flex', 'flex-direction': 'column', 'justify-content': 'space-evenly', flex: '1 1 auto', gap: px(20) }, items.map((i) => inColour(i, colour(fg))).filter((k): k is DesignElement => Boolean(k))),
        ]);
      const before = half('before', c.text('before_label', 'label'), c.text('before_head', 'heading'), c.list('before_items', 'lead'), 'surface', 'ink');
      const after = half('after', c.text('after_label', 'label'), c.text('after_head', 'heading'), c.list('after_items', 'lead'), 'accent', 'on-accent');
      return root(c, [region('split', { display: 'flex', 'flex-direction': 'row', flex: '1 1 auto', 'min-height': '0' }, [before, after])], { pad: 0, gap: 0, justify: 'flex-start' });
    },
  }),

  defineLayout({
    id: 'slide-quote-initials', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'paper',
    purpose: 'A quote set very large, with a round badge of initials and the name of the person who said it.',
    avoidWhen: 'The quote is longer than 160 characters, or no name can be given.',
    slots: [
      { kind: 'text', name: 'quote', required: true, hint: 'The quote, up to 160 characters.', max: 160 },
      { kind: 'text', name: 'initials', required: true, hint: 'Up to three letters, such as "MC".', max: 3 },
      { kind: 'text', name: 'name', required: true, hint: 'The person who said it, up to 40 characters.', max: 40 },
      { kind: 'text', name: 'role', required: false, hint: 'Their role or place, up to 60 characters.', max: 60 },
    ],
    build(c) {
      const badge = region('badge', { width: px(176), height: px(176), 'border-radius': '50%', background: colour('accent'), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0' }, [
        c.text('initials', 'title', { colour: colour('on-accent'), align: 'center' }),
      ]);
      return root(c, [
        region('quote-block', { display: 'flex', 'flex-direction': 'column', 'justify-content': 'center', flex: '1 1 auto', 'min-height': '0' }, [c.text('quote', 'quote')]),
        region('by', { display: 'flex', 'flex-direction': 'row', gap: px(36), 'align-items': 'center' }, [
          badge,
          region('who', stack(6), [c.text('name', 'heading'), c.text('role', 'lead', { colour: colour('muted') })]),
        ]),
      ], { justify: 'space-between', gap: 48 });
    },
  }),

  defineLayout({
    id: 'slide-agenda-rows', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'An agenda as large numbered rows across the full width, alternate rows lightly tinted.',
    avoidWhen: 'There are more than six items, or the items need times and places in columns.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The agenda title, up to 40 characters.', max: 40 },
      { kind: 'list', name: 'items', required: true, hint: 'Three to six agenda items, up to 48 characters each.', max: 48, items: [3, 6] },
    ],
    build(c) {
      // The item words come from the library's list helper, so a long item steps down the type scale like every other slot.
      const texts = c.list('items', 'lead', { colour: colour('ink') });
      const rows = texts.map((text, i) => el(`row-${i}`, 'div', { display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: px(40), padding: `${px(8)} ${px(40)}`, background: colour(i % 2 === 0 ? 'surface' : 'paper'), 'box-sizing': 'border-box', flex: '1 1 0', 'min-height': '0' }, [
        words(`row-${i}-no`, 'font-display', c.scale.heading.size, 'accent', String(i + 1).padStart(2, '0'), { width: px(88), 'flex-shrink': '0' }),
        text,
      ]));
      return root(c, [c.text('title', 'title'), region('rows', { display: 'flex', 'flex-direction': 'column', flex: '1 1 auto', 'min-height': '0' }, rows)], { gap: 36 });
    },
  }),

  defineLayout({
    id: 'slide-closing-action', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'accent',
    purpose: 'The closing slide: one large action on the accent colour, with the one way to act on it.',
    avoidWhen: 'There is more than one action, or the action needs a long explanation.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The ask, up to 40 characters, such as "Book a site visit".', max: 40 },
      { kind: 'text', name: 'action', required: true, hint: 'The one action, up to 30 characters, such as "Reply by Friday".', max: 30 },
      { kind: 'text', name: 'contact', required: false, hint: 'Where to act, such as an email or a place, up to 60 characters.', max: 60 },
    ],
    quiet: true,
    build(c) {
      return root(c, [
        c.text('title', 'title', { colour: colour('on-accent') }),
        region('action', { background: colour('ink'), 'border-radius': px(c.theme.radius.lg), padding: `${px(36)} ${px(56)}`, 'align-self': 'flex-start', 'box-sizing': 'border-box' }, [
          c.text('action', 'quote', { colour: colour('paper') }),
        ]),
        c.text('contact', 'small', { colour: colour('on-accent') }),
      ], { paper: 'accent', ink: 'on-accent', justify: 'space-between' });
    },
  }),
  defineLayout({
    id: 'slide-wall-facts', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'A wall of four to six facts: each a large figure with its label, in a grid that fills the board.',
    avoidWhen: 'There is one number to stress (use slide-dark-metric), or the facts need more than a short label each.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'What the facts add up to, up to 60 characters.', max: 60 },
      { kind: 'figure', name: 'facts', required: true, hint: 'Four to six facts: value up to 8 characters, label up to 40.', max: 8, labelMax: 40, items: [4, 6] },
    ],
    build(c) {
      // Four facts take the heading role. Five or six share the same height in two rows, so each value takes the lead role and
      // stays inside its tile in every theme, rather than rising over the tile's edge.
      const many = ((c.content['facts'] as unknown[] | undefined)?.length ?? 0) >= 5;
      const cells = c.figures('facts', { role: many ? 'lead' : 'heading', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted') });
      const n = cells.length;
      const columns = n === 4 ? 2 : 3;
      const tiles = cells.map((f, i) => region(`fact-${i}`, {
        background: colour('surface'), 'border-radius': px(c.theme.radius.lg), padding: px(20), 'box-sizing': 'border-box',
        display: 'flex', 'flex-direction': 'column', 'justify-content': 'flex-end', 'min-height': '0', 'min-width': '0',
        ...(n === 5 && i === 4 ? { 'grid-column': 'span 2' } : {}),
      }, [f])).filter((t): t is DesignElement => Boolean(t));
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading'),
        region('wall', { display: 'grid', 'grid-template-columns': `repeat(${columns}, minmax(0, 1fr))`, 'grid-auto-rows': 'minmax(0, 1fr)', gap: px(c.size.gutter), flex: '1 1 auto', 'min-height': '0' }, tiles),
      ], { gap: 40 });
    },
  }),
];
