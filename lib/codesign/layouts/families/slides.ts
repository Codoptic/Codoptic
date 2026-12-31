/** Slides: 1280 by 720. The classic covers, a section divider, a table and a team. The designed compositions are in slides-designed.ts. Each composition closes up when an optional slot is empty. */
import { colour, el, group, px, stack, token, words } from '../build';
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
    id: 'slide-statement', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'open', ground: 'paper',
    purpose: 'One point in words: a large title across the top, and the sentence or short lines that explain it set large under it.',
    avoidWhen: 'The slide has figures, a table, a chart or three or more list items: each has a layout of its own.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A short label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The point of the slide, up to 58 characters.', max: 58 },
      { kind: 'text', name: 'lead', required: true, hint: 'One or two sentences, or up to five short lines, up to 260 characters.', max: 260 },
    ],
    build(c) {
      const lead = String(c.content.lead ?? '');
      const inner = c.size.w - 2 * M;
      const title = String(c.content.title ?? '');
      const titleSize = fitSize(title, inner, c.size.h * 0.32, 84, 1.05);
      // Each line the writer broke takes its own row. The lead steps down until the title, the rule, the lead and the kicker
      // all fit the slide's height with their gaps, so the longest wording never runs past the foot.
      const rows = lead.split('\n').filter(Boolean);
      const leadH = (size: number) => rows.reduce((sum, row) => sum + Math.max(1, linesOf(row, size, inner * 0.92)), 0) * size * 1.4;
      const kickerH = c.has('kicker') ? c.scale.label.size * BODY_LINE + 32 : 0;
      const fixedH = kickerH + displayHeight(title, titleSize, inner) + c.theme.weight.heavy + 36 * 2;
      const budget = c.size.h - 2 * M - SLACK - fixedH;
      let leadSize = 40;
      while (leadSize > 20 && leadH(leadSize) > budget) leadSize -= 2;
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        // The title and its words are one group, so a short point never leaves a hole between them.
        body('point', [
          c.text('title', 'title', { extra: { 'font-size': px(titleSize) } }),
          bar('rule', '120px', c.theme.weight.heavy),
          c.text('lead', 'lead', { colour: colour('ink'), extra: { 'font-size': px(leadSize), 'line-height': '1.4', 'max-width': '92%' } }),
        ], { 'justify-content': 'center', gap: px(36) }),
      ]);
    },
  }),

  defineLayout({
    id: 'slide-table', family: 'slide', sizes: [...sizes], defaultSize: 'slide', density: 'dense', ground: 'paper',
    purpose: 'A plain table of two to ten rows, with a title saying what to see in it.',
    avoidWhen: 'The data is a single series (use a chart), or there are more than ten rows.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the title.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'What the table shows, up to 70 characters.', max: 70 },
      { kind: 'table', name: 'table', required: true, hint: 'Columns (2 to 5) and rows (2 to 10). Each cell up to 22 characters.', columns: [2, 5], rows: [2, 10], max: 22 },
      { kind: 'text', name: 'source', required: false, hint: 'Where the numbers come from. Leave it out if it repeats the title.', max: 60 },
    ],
    build(c) {
      const titleText = String(c.content.title ?? '');
      const grid = c.content.table as { columns: string[]; rows: string[][] };
      const W = c.size.w - 2 * c.size.margin;
      const inner = c.size.h - 2 * c.size.margin;
      const rowCount = grid.rows.length;
      // Type steps by rows (px, 0.75 pt each): up to 4 rows 24 px, 5 to 6 rows 21.33, 7 to 8 rows 18.67, more 16. A short table reads larger.
      const few = rowCount <= 4;
      const dense = rowCount >= 9;
      const basePad = few ? 14 : dense ? 6 : 9;
      const baseBody = rowCount <= 4 ? 24 : rowCount <= 6 ? 21.33 : rowCount <= 8 ? 18.67 : 16;
      // Each step down the type ladder is one step, and nothing goes under 16 px.
      const ladder = [24, 21.33, 18.67, 16].filter((b) => b <= baseBody);
      const labelSize = c.scale.label.size;
      // The table lays its columns out to their content (auto layout): each column takes its widest text, and the columns share
      // the width in that proportion when they are too wide for the slide. Each cell keeps a gutter for its padding.
      const pad0 = c.size.gutter * 1.5;
      const colInner = (body: number): number[] => {
        const need = grid.columns.map((t, i) => Math.max(t.length * labelSize * 1.17 * 0.6, ...grid.rows.map((r) => String(r[i] ?? '').length * body * 0.6)) + pad0);
        const sum = need.reduce((a, b) => a + b, 0);
        return need.map((n) => (sum > W ? (n * W) / sum : n + (W - sum) / need.length) - pad0);
      };
      // The real height of the table: a header line of labels, then each row's lines at its size at line 1.25, and the padding above and below each row.
      const tableH = (pad: number, body: number) => {
        const widths = colInner(body);
        const headLines = Math.max(1, ...grid.columns.map((t, i) => linesOf(t.toUpperCase(), labelSize * 1.17, widths[i]!)));
        const head = headLines * labelSize * 1.3 + 2 * pad;
        const rows = grid.rows.reduce((sum, r) => sum + Math.max(1, ...r.map((cell, i) => linesOf(String(cell), body, widths[i]!))) * body * 1.25 + 2 * pad + 1, 0);
        return head + rows;
      };
      const source = String(c.content.source ?? '');
      const sourceH = source ? bodyHeight(source, c.scale.small.size, W) : 0;
      // The title steps down first, then the row padding, then the row type, one step at a time.
      const titles = [c.scale.title.size, 72, 64, 56, 48];
      const pads = [basePad, Math.max(4, Math.round(basePad / 2)), 4];
      const choices = [
        ...titles.map((title) => ({ title, pad: basePad, body: baseBody })),
        ...pads.slice(1).map((pad) => ({ title: 48, pad, body: baseBody })),
        ...ladder.slice(1).map((body) => ({ title: 48, pad: 4, body })),
      ];
      const kickerH = c.has('kicker') ? c.scale.label.size * BODY_LINE + 28 : 0;
      const gaps = 28 * (1 + (sourceH ? 1 : 0));
      const totalAt = (o: { title: number; pad: number; body: number }) =>
        kickerH + displayHeight(titleText, o.title, W) + tableH(o.pad, o.body) + sourceH + gaps;
      const picked = choices.find((o) => totalAt(o) <= inner - SLACK) ?? choices[choices.length - 1]!;
      // Rows spread to a pitch by their count, but never less than their real height, and never past the room under the title and source.
      const pitch = few ? 96 : 64;
      const room = inner - SLACK - kickerH - displayHeight(titleText, picked.title, W) - sourceH - gaps;
      const natural = tableH(picked.pad, picked.body);
      const height = Math.max(natural, Math.min(rowCount * pitch + 48, room));
      const table = c.table('table', { id: 'table', dense: true, bodySize: picked.body, rowPad: picked.pad, extra: { 'max-width': '100%', 'font-size': 'inherit', height: px(height) } });
      // A source that repeats the title (or is the title) is left out, so the caption does not say the title twice.
      const title = titleText.trim().toLowerCase();
      const sourceKey = source.trim().toLowerCase();
      const repeats = sourceKey.length > 0 && title.length > 0 && (title.includes(sourceKey) || sourceKey.includes(title));
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'title', { extra: { 'font-size': px(picked.title) } }),
        group('table-wrap', { flex: '1 1 auto', display: 'flex', 'flex-direction': 'column', 'justify-content': 'center', 'min-height': '0' }, [table]),
        // The source sits under the table, on the root's own margin: no second indent, so it never lies over the rows.
        ...(repeats ? [] : [c.text('source', 'small', { colour: colour('muted') })]),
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
      // The title keeps the title role, and steps down only until it takes at most two lines.
      const titleText = String(c.content.title ?? '');
      const titleSize = [c.scale.title.size, 72, 64, 56, 48].find((s) => linesOf(titleText, s, W) <= 2) ?? 48;
      const titleH = displayHeight(titleText, titleSize, W);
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
        return group(`person-${i}`, stack(18, { 'min-width': '0' }), [badgeEl, name, role]);
      });
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'title', { extra: { 'font-size': px(titleSize) } }),
        people.length
          // The row stands at the foot of the slide with every badge at one height, also when one role takes two lines.
          ? group('people', { display: 'grid', 'grid-template-columns': `repeat(${n}, minmax(0, 1fr))`, 'align-content': 'end', 'align-items': 'start', gap: px(gap), flex: '1 1 auto', 'min-height': '0' }, cards)
          : undefined,
      ], { justify: 'flex-start', gap: 48 });
    },
  }),
];
