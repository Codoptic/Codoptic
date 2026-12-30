/** Slides: 1280 by 720. The classic covers, a section divider, a table and a team. The designed compositions are in slides-designed.ts. Each composition closes up when an optional slot is empty. */
import { colour, el, group, px, stack, table as tableEl, token, words } from '../build';
import type { TableData } from '../types';
import { STEP_FACTOR } from '../scale';
import type { DesignElement } from '../../types';
import type { Layout } from '../types';
import { fitSize } from '../parts-posters';
import { bar, body, col, defineLayout, line, root } from './common';
import { BODY_LINE, bodyHeight, bodySize as bodySizeOf, displayHeight, linesOf } from './slide-fit';

const sizes = ['slide'] as const;
const M = 72;
/** Room kept free under each measured stack, so a line that wraps once more than estimated still stays on the slide. */
const SLACK = 16;

/** The words of a band across the foot of a slide, with the margin kept on both sides and below. */
function foot(id: string, e: DesignElement | undefined): DesignElement | undefined {
  return e ? group(id, { padding: `0 ${px(M)} ${px(M * 0.75)}`, 'box-sizing': 'border-box' }, [e]) : undefined;
}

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
      { kind: 'picture', name: 'picture', required: false, hint: 'An optional picture for the right side, running to the edges. Give it alt text.' },
    ],
    build(c) {
      const picture = c.picture('picture', { id: 'picture' });
      const text = col('text', [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'title'),
        bar('rule', '120px', c.theme.weight.heavy),
        c.text('subtitle', 'body', { colour: colour('muted') }),
      ], 32, { 'justify-content': 'center', flex: '1 1 0', 'min-width': '0', padding: `0 ${px(M)}`, 'box-sizing': 'border-box' });
      const visual = picture ? group('visual', { flex: '0 0 38%', display: 'flex', 'min-height': '0' }, [picture]) : undefined;
      return root(c, [
        line('body', [text, visual], 0, { flex: '1 1 auto', 'min-height': '0', 'align-items': 'stretch' }),
        foot('foot', c.text('meta', 'small', { colour: colour('muted') })),
      ], { pad: 0, gap: 0, justify: 'flex-start' });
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
      // The title takes at most 38% of the board's height, so the block with its subtitle and footer always fits the slide.
      const heroSize = fitSize(String(c.content.title ?? ''), c.size.w - 2 * M, c.size.h * 0.38, c.scale.hero.size, 1.0);
      return root(c, [
        // The block is at least its own height, so a two-line subtitle pushes the footer down instead of lying over it.
        body('centre', [
          c.text('kicker', 'label', { colour: colour('accent'), align: 'center' }),
          c.text('title', 'hero', { align: 'center', extra: { 'font-size': px(heroSize) } }),
          bar('rule', '120px', c.theme.weight.heavy),
          c.text('subtitle', 'lead', { colour: colour('muted'), align: 'center' }),
        ], { 'align-items': 'center', gap: px(32), 'min-height': 'auto' }),
        line('foot', [c.text('meta', 'small', { colour: colour('muted'), align: 'center' })], 0, { 'justify-content': 'center' }),
      ]);
    },
  }),

  defineLayout({
    id: 'slide-cover-bleed', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'accent',
    purpose: 'Opening slide on a full field of the accent colour, with a large title filling the lower half.',
    avoidWhen: 'The title is longer than 30 characters, or the audience expects a neutral page.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The deck title, up to 30 characters.', max: 30 },
      { kind: 'text', name: 'subtitle', required: false, hint: 'One line, up to 90 characters.', max: 90 },
      { kind: 'text', name: 'meta', required: false, hint: 'Date, presenter or place.', max: 60 },
    ],
    build(c) {
      const on = colour('on-accent');
      // The kicker, the rule, two lines of subtitle and the foot take a little over half the height; the title fits in the rest,
      // at the 1.28 em a line the display faces are drawn with.
      const heroSize = fitSize(String(c.content.title ?? ''), c.size.w - 2 * M, c.size.h * 0.48, c.scale.hero.size, 1.28);
      return root(c, [
        group('top', { padding: `${px(M)} ${px(M)} 0`, 'box-sizing': 'border-box' }, [c.text('kicker', 'label', { colour: on })]),
        // With no kicker above it, the title centres in the free height instead of sinking to the foot and leaving the top empty.
        body('title-block', [
          c.text('title', 'hero', { colour: on, extra: { 'font-size': px(heroSize) } }),
          bar('rule', '160px', c.theme.weight.heavy, 'on-accent'),
          c.text('subtitle', 'lead', { colour: on }),
        ], { 'justify-content': c.has('kicker') ? 'flex-end' : 'center', gap: px(36), 'align-items': 'flex-start', padding: `0 ${px(M)} ${c.has('meta') ? '0' : px(M)}`, 'box-sizing': 'border-box' }),
        foot('foot', c.text('meta', 'small', { colour: on })),
      ], { paper: 'accent', ink: 'on-accent', pad: 0, gap: 0, justify: 'flex-start' });
    },
  }),

  defineLayout({
    id: 'slide-section', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'paper',
    purpose: 'A section divider: a very large number, one large title and a line that says what the section covers.',
    avoidWhen: 'The section has no title, or the deck would need a divider on every other slide.',
    slots: [
      { kind: 'text', name: 'index', required: false, hint: 'The section number, such as "02". Two characters.', max: 4 },
      { kind: 'text', name: 'title', required: true, hint: 'The section title, up to 40 characters.', max: 40 },
      { kind: 'text', name: 'lead', required: false, hint: 'One line on what the section covers, up to 140 characters.', max: 140 },
    ],
    build(c) {
      // The number, the title and the lead step down together, until the three fit the slide's height with their gaps.
      const W = c.size.w - 2 * M;
      const inner = c.size.h - 2 * M;
      const title = String(c.content.title ?? '');
      const lead = String(c.content.lead ?? '');
      const indexOn = c.has('index');
      const heightOf = (s: { index: number; title: number; lead: number }) =>
        (indexOn ? displayHeight('0', s.index, W) + 32 : 0) + displayHeight(title, s.title, W) + 4 + 32 + (lead ? 32 + bodyHeight(lead, s.lead, W) : 0);
      // The number gives way first, then the lead, and the title last, so a short title keeps its size.
      const candidates = [
        ...[150, 140, 130, 120, 110, 100, 96].map((index) => ({ index, title: 88, lead: 36 })),
        ...[32, 28, 26].map((lead) => ({ index: 96, title: 88, lead })),
        ...[80, 72, 64, 56].map((title) => ({ index: 96, title, lead: 26 })),
      ];
      const s = candidates.find((k) => heightOf(k) <= inner - SLACK) ?? candidates[candidates.length - 1]!;
      return root(c, [
        indexOn ? c.text('index', 'hero', { colour: colour('accent'), extra: { 'font-size': px(s.index) } }) : undefined,
        // With no number, the title centres in the free height instead of sinking to the foot and leaving the top empty.
        body('lower', [
          c.text('title', 'title', { extra: { 'font-size': px(s.title) } }),
          bar('rule', '120px', c.theme.weight.heavy),
          c.text('lead', 'lead', { colour: colour('muted'), extra: { 'font-size': px(s.lead) } }),
        ], { 'justify-content': indexOn ? 'flex-end' : 'center', gap: px(32) }),
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'slide-table', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'A plain table of two to four rows, with a title saying what to see in it.',
    avoidWhen: 'The data is a single series (use a chart), or there are more than four rows.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'What the table shows, up to 70 characters.', max: 70 },
      { kind: 'table', name: 'table', required: true, hint: 'Columns (2 to 5) and rows (2 to 4). Each cell up to 22 characters.', columns: [2, 5], rows: [2, 4], max: 22 },
      { kind: 'text', name: 'source', required: false, hint: 'Where the numbers come from.', max: 60 },
    ],
    build(c) {
      // The title and the table's type step down together, until the table, the title and the source fit the slide's height.
      const W = c.size.w - 2 * M;
      const inner = c.size.h - 2 * M;
      const data = c.content.table as TableData;
      const title = String(c.content.title ?? '');
      const source = String(c.content.source ?? '');
      const cellPad = c.size.gutter * 0.4 * 2;
      const colW = W / Math.max(1, data.columns.length);
      const tableHeight = (step: number) => {
        const bodySize = c.scale.body.size * STEP_FACTOR ** step;
        const header = c.scale.label.size * BODY_LINE + cellPad;
        return data.rows.reduce((sum, row) => sum + Math.max(...row.map((cell) => linesOf(cell, bodySize, colW - 16) * bodySize * c.scale.body.line)) + cellPad, header);
      };
      const sourceH = source ? bodyHeight(source, c.scale.small.size, W) : 0;
      const totalAt = (titleSize: number, step: number) => {
        const count = (c.has('kicker') ? 1 : 0) + 1 + 1 + (source ? 1 : 0);
        const kickerH = c.has('kicker') ? c.scale.label.size * BODY_LINE : 0;
        return kickerH + bodyHeight(title, titleSize, W) + tableHeight(step) + sourceH + 28 * (count - 1);
      };
      // The first choice in this order that fits: the title at its own size before the table steps down.
      const choices = [c.scale.heading.size, 46, 40].flatMap((titleSize) => [0, 1, 2].map((step) => ({ titleSize, step })));
      const picked = choices.find((o) => totalAt(o.titleSize, o.step) <= inner - SLACK) ?? { titleSize: 40, step: 2 };
      const table = tableEl('table', data, c.theme, c.size, picked.step, { extra: { 'max-width': '100%', 'font-size': 'inherit' } });
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading', { extra: { 'font-size': px(picked.titleSize) } }),
        group('table-wrap', { flex: '1 1 auto', display: 'flex', 'flex-direction': 'column', 'justify-content': 'center', 'min-height': '0' }, [table]),
        // The root already keeps the margin on both sides, so the source sits on the table's edge with no second indent.
        c.text('source', 'small', { colour: colour('muted') }),
      ], { justify: 'flex-start', gap: 28 });
    },
  }),

  defineLayout({
    id: 'slide-team', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'paper',
    purpose: 'Two to four people, each with an initial badge, a name and a role, in one row.',
    avoidWhen: 'There are more than four people (use a table), or the slide is about the product.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The title, up to 60 characters.', max: 60 },
      { kind: 'figure', name: 'people', required: true, hint: 'Two to four people: value is the name (up to 20 characters), label the role (up to 36).', max: 20, labelMax: 36, items: [2, 4] },
    ],
    build(c) {
      const people = (c.content.people as Array<{ value: string; label: string }> | undefined) ?? [];
      const W = c.size.w - 2 * M;
      const inner = c.size.h - 2 * M;
      const n = Math.max(1, people.length);
      const gap = c.size.gutter * 2;
      const colW = (W - (n - 1) * gap) / n;
      const titleH = bodyHeight(String(c.content.title ?? ''), c.scale.heading.size, W);
      const kickerH = c.has('kicker') ? c.scale.label.size * BODY_LINE : 0;
      // The people take the room the title and kicker leave; their gaps are the root's gap of 48 px.
      const roomH = inner - SLACK - kickerH - titleH - 48 * ((c.has('kicker') ? 1 : 0) + 1);
      // The badge is the largest of 200, 160 or 136 px that leaves the room for a name and a role under it.
      const badge = [n >= 4 ? 160 : 200, 136, 112].find((b) => b <= roomH * 0.42) ?? 112;
      const avail = roomH - badge - 36;
      // The names share one size and the roles share one size, so the row reads as one line of type.
      const nameSize = Math.min(...people.map((p) => bodySizeOf(p.value, colW, avail * 0.5, c.scale.heading.size)));
      const nameH = Math.max(...people.map((p) => linesOf(p.value, nameSize, colW))) * nameSize * BODY_LINE;
      const roleSize = Math.min(...people.map((p) => bodySizeOf(p.label, colW, avail - nameH, c.scale.lead.size)));
      const cards = people.map((p, i) => {
        // The initials come from the name the caller gave, so nothing is invented.
        const initials = p.value.split(/\s+/).map((w) => w.charAt(0)).slice(0, 2).join('').toUpperCase();
        const badgeEl = el(`person-${i}-badge`, 'div', {
          width: px(badge), height: px(badge), 'border-radius': px(999), background: colour('accent'), color: colour('on-accent'),
          display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0',
          'font-family': token('font-display'), 'font-size': px(Math.round(badge * 0.4)), 'font-weight': '600',
        }, [{ text: initials }]);
        const name = words(`person-${i}-name`, 'heading', p.value, c.theme, c.scale, 0, { colour: colour('ink'), extra: { 'font-size': px(nameSize) } });
        const role = words(`person-${i}-role`, 'lead', p.label, c.theme, c.scale, 0, { colour: colour('muted'), extra: { 'font-size': px(roleSize) } });
        // Named for what they hold, so a name nobody gave is found and listed in the reply.
        name.name = `person_${i}_name`;
        return group(`person-${i}`, stack(18, { 'justify-content': 'flex-end', 'min-width': '0' }), [badgeEl, name, role]);
      });
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'heading'),
        people.length
          ? group('people', { display: 'grid', 'grid-template-columns': `repeat(${n}, minmax(0, 1fr))`, 'grid-auto-rows': '1fr', gap: px(gap), flex: '1 1 auto', 'min-height': '0' }, cards)
          : undefined,
      ], { justify: 'flex-start', gap: 48 });
    },
  }),
];
