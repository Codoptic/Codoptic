/** Web landing sections: 1440 wide, each section a band that stacks with the others into a full page. */
import { colour, group, grid, px, stack, words } from '../build';
import type { BuildCtx } from '../types';
import type { DesignElement } from '../../types';
import { bar, body, col, defineLayout, footer, line, root, withStyle } from './common';

const SECTION_HEIGHT = 640;

/** A section band: the same root as any board, but its height is the section's own, so the sections stack into a page. */
const section = (e: DesignElement): DesignElement => withStyle(e, { 'min-height': px(SECTION_HEIGHT) }) as DesignElement;

const cta = (c: BuildCtx, name: string) => {
  const text = c.text(name, 'heading', { colour: colour('on-accent') });
  return text ? group(`${name}-button`, { display: 'inline-flex', background: colour('accent'), 'border-radius': px(c.theme.radius.pill), padding: `${px(18)} ${px(36)}` }, [text]) : undefined;
};

export const WEB_LAYOUTS = [
  defineLayout({
    id: 'web-hero', family: 'web', sizes: ['web'], defaultSize: 'web', density: 'open',
    purpose: 'The top of a landing page: a large headline and one line with a button, with a picture beside them when there is one.',
    avoidWhen: 'The headline is longer than 60 characters, or the page has no picture and needs a stronger title (use web-cta).',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A label above the headline, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'title', required: true, hint: 'The headline, up to 60 characters.', max: 60, role: 'hero' },
      { kind: 'text', name: 'lead', required: false, hint: 'One or two sentences, up to 200 characters.', max: 200, role: 'lead' },
      { kind: 'text', name: 'cta', required: false, hint: 'The button, up to 24 characters.', max: 24 },
      { kind: 'picture', name: 'picture', required: false, hint: 'An optional picture on the right. Give it alt text.' },
    ],
    build(c) {
      const picture = c.picture('picture', { id: 'picture' });
      const text = col('text', [
        c.text('kicker', 'label', { colour: colour('accent') }),
        c.text('title', 'hero'),
        c.text('lead', 'lead', { colour: colour('muted') }),
        cta(c, 'cta'),
      ], 28, { 'justify-content': 'center', 'align-items': 'flex-start', flex: '1 1 0', 'min-width': '0' });
      const visual = picture ? group('visual', { flex: '0 0 42%', display: 'flex', 'min-height': '0', height: px(SECTION_HEIGHT - c.size.margin * 2) }, [picture]) : undefined;
      return section(root(c, [line('body', [text, visual], c.size.gutter * 3, { 'align-items': 'center', flex: '1 1 auto' })], { justify: 'center' }));
    },
  }),

  defineLayout({
    id: 'web-features', family: 'web', sizes: ['web'], defaultSize: 'web', density: 'dense',
    purpose: 'A features section: a heading and three or four features, each with a short name and one line of text, in columns.',
    avoidWhen: 'There are more than four features, or a feature needs more than 120 characters.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The section heading, up to 60 characters.', max: 60, role: 'heading' },
      { kind: 'figure', name: 'features', required: true, hint: 'Three or four features: value is the name (up to 24 characters), label one line (up to 120).', max: 24, labelMax: 120, items: [3, 4] },
    ],
    build(c) {
      const features = c.figures('features', { role: 'heading', labelRole: 'body', colour: colour('ink'), labelColour: colour('muted') });
      const cells = features.map((f) => withStyle(f, { 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(24), 'min-width': '0' }) as DesignElement);
      return section(root(c, [
        c.text('title', 'title'),
        body('features', [group('features-grid', grid(`repeat(${cells.length}, minmax(0, 1fr))`, c.size.gutter * 2), cells)], { 'justify-content': 'center', gap: px(32) }),
      ], { justify: 'center', gap: c.size.gutter * 2 }));
    },
  }),

  defineLayout({
    id: 'web-proof', family: 'web', sizes: ['web'], defaultSize: 'web', density: 'open',
    purpose: 'A proof section: a row of big numbers with their labels, and one short quotation beneath.',
    avoidWhen: 'There are no numbers to show, or the quotation is longer than 150 characters.',
    slots: [
      { kind: 'figure', name: 'figures', required: true, hint: 'Three or four figures: value up to 8 characters, label up to 40.', max: 8, labelMax: 40, items: [3, 4] },
      { kind: 'text', name: 'quote', required: false, hint: 'A short quotation, up to 150 characters.', max: 150, role: 'heading' },
      { kind: 'text', name: 'attribution', required: false, hint: 'Who said it, up to 60 characters.', max: 60, role: 'small' },
    ],
    build(c) {
      const figures = c.figures('figures', { role: 'hero', labelRole: 'body', colour: colour('ink'), labelColour: colour('muted') });
      return section(root(c, [
        group('numbers', grid(`repeat(${figures.length}, minmax(0, 1fr))`, c.size.gutter * 2), figures),
        body('quote', [
          bar('rule', '64px', c.theme.weight.heavy),
          c.text('quote', 'heading'),
          c.text('attribution', 'small', { colour: colour('muted') }),
        ], { 'justify-content': 'flex-end', gap: px(20) }),
      ], { justify: 'space-between', gap: c.size.gutter * 2 }));
    },
  }),

  defineLayout({
    id: 'web-steps', family: 'web', sizes: ['web'], defaultSize: 'web', density: 'dense',
    purpose: 'A how-it-works section: a heading and three to five numbered steps in a row.',
    avoidWhen: 'The steps depend on dates (use a timeline on a slide), or there are more than five steps.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The section heading, up to 60 characters.', max: 60, role: 'heading' },
      { kind: 'list', name: 'steps', required: true, hint: 'Three to five steps, up to 70 characters each.', max: 70, items: [3, 5] },
    ],
    build(c) {
      const items = c.list('steps', 'lead', { colour: colour('ink') });
      const cells = items.map((item, i) => group(`step-${i}`, stack(18, { 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`, 'padding-top': px(22), 'min-width': '0', flex: '1 1 0' }), [
        words(`step-no-${i}`, 'figure', String(i + 1).padStart(2, '0'), c.theme, c.scale, 0, { colour: colour('accent'), id: `step-no-${i}` }),
        item,
      ]));
      return section(root(c, [
        c.text('title', 'title'),
        line('steps', cells, c.size.gutter * 2, { 'align-items': 'flex-start', flex: '1 1 auto' }),
      ], { justify: 'center', gap: c.size.gutter * 2 }));
    },
  }),

  defineLayout({
    id: 'web-faq', family: 'web', sizes: ['web'], defaultSize: 'web', density: 'dense',
    purpose: 'A questions section: a heading and two to four questions, each with its answer beneath, in two columns.',
    avoidWhen: 'There are more than four questions, or an answer runs past 200 characters.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The section heading, up to 60 characters.', max: 60, role: 'heading' },
      { kind: 'figure', name: 'questions', required: true, hint: 'Two to four questions: value is the question (up to 80 characters), label the answer (up to 200).', max: 80, labelMax: 200, items: [2, 4] },
    ],
    build(c) {
      const qs = c.figures('questions', { role: 'lead', labelRole: 'body', colour: colour('ink'), labelColour: colour('muted') });
      const cells = qs.map((q) => withStyle(q, { 'border-top': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'padding-top': px(22), 'min-width': '0' }) as DesignElement);
      return section(root(c, [
        c.text('title', 'title'),
        group('questions', grid(`repeat(${Math.min(2, Math.max(1, cells.length))}, minmax(0, 1fr))`, c.size.gutter * 3, { 'row-gap': px(c.size.gutter * 2) }), cells),
      ], { justify: 'center', gap: c.size.gutter * 2 }));
    },
  }),

  defineLayout({
    id: 'web-cta', family: 'web', sizes: ['web'], defaultSize: 'web', density: 'open',
    purpose: 'The closing band of a landing page: one headline, one line, one button and a contact line.',
    avoidWhen: 'The page has no next step to offer, or the headline is longer than 60 characters.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The closing headline, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'One line, up to 160 characters.', max: 160, role: 'lead' },
      { kind: 'text', name: 'cta', required: false, hint: 'The button, up to 24 characters.', max: 24 },
      { kind: 'text', name: 'contact', required: false, hint: 'A contact line, up to 60 characters.', max: 60, role: 'small' },
    ],
    build(c) {
      return section(root(c, [
        body('ask', [c.text('title', 'title'), c.text('lead', 'lead', { colour: colour('muted') }), cta(c, 'cta')], { 'justify-content': 'center', gap: px(28), 'align-items': 'flex-start' }),
        footer('foot', c.text('contact', 'small', { colour: colour('muted') }), undefined),
      ], { justify: 'space-between', gap: c.size.gutter * 2 }));
    },
  }),
];
