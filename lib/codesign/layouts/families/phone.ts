/** Phone screens: 390 by 844. Six screens for a small app: welcome, list, detail, settings, activity and a question. */
import { colour, group, px, stack } from '../build';
import type { BuildCtx } from '../types';
import type { DesignElement } from '../../types';
import { bar, body, defineLayout, root, withStyle } from './common';

const button = (c: BuildCtx, name: string): DesignElement | undefined => {
  const text = c.text(name, 'heading', { colour: colour('on-accent'), align: 'center' });
  return text ? group(`${name}-button`, { display: 'flex', 'align-items': 'center', 'justify-content': 'center', background: colour('accent'), 'border-radius': px(c.theme.radius.pill), padding: `${px(16)} ${px(24)}`, 'min-height': px(56) }, [text]) : undefined;
};

const picture = (c: BuildCtx, height: number) => {
  const p = c.picture('picture', { id: 'picture' });
  return p ? group('visual', { height: px(height), display: 'flex', 'flex-shrink': '0', margin: `${px(-c.size.margin)} ${px(-c.size.margin)} 0` }, [p]) : undefined;
};

const rowStyle = (c: BuildCtx) => ({ display: 'flex', 'flex-direction': 'row-reverse', 'justify-content': 'space-between', 'align-items': 'baseline', padding: `${px(16)} 0`, 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}` });

export const PHONE_LAYOUTS = [
  defineLayout({
    id: 'phone-welcome', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'open',
    purpose: 'The first screen of an app: a picture at the top if there is one, a welcome, one line and one button.',
    avoidWhen: 'The app needs a sign-in form on the first screen, or the welcome line is longer than 120 characters.',
    slots: [
      { kind: 'picture', name: 'picture', required: false, hint: 'An optional picture across the top. Give it alt text.' },
      { kind: 'text', name: 'title', required: true, hint: 'The welcome, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'text', name: 'lead', required: false, hint: 'One line under it, up to 120 characters.', max: 120, role: 'body' },
      { kind: 'text', name: 'cta', required: true, hint: 'The button, up to 20 characters.', max: 20 },
    ],
    build(c) {
      return root(c, [
        picture(c, c.size.h * 0.44),
        body('text', [c.text('title', 'title'), c.text('lead', 'body', { colour: colour('muted') })], { 'justify-content': 'center', gap: px(14), 'align-items': 'flex-start' }),
        button(c, 'cta'),
      ], { justify: 'space-between', gap: 24 });
    },
  }),

  defineLayout({
    id: 'phone-list', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'dense',
    purpose: 'A list screen: a heading and two to five rows, each with its name on the left and its value on the right.',
    avoidWhen: 'Each row needs more than a name and one value (use phone-detail), or there are more than five rows.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The screen heading, up to 30 characters.', max: 30, role: 'heading' },
      { kind: 'figure', name: 'rows', required: true, hint: 'Two to five rows: value up to 10 characters, label (the row name) up to 36.', max: 10, labelMax: 36, items: [2, 5] },
      { kind: 'text', name: 'footnote', required: false, hint: 'A short note under the list, up to 80 characters.', max: 80, role: 'small' },
    ],
    build(c) {
      const rows = c.figures('rows', { role: 'body', labelRole: 'body', colour: colour('ink'), labelColour: colour('ink') })
        .map((r) => withStyle(r, rowStyle(c)));
      return root(c, [
        c.text('title', 'title'),
        rows.length ? group('rows', stack(0), rows) : undefined,
        c.text('footnote', 'small', { colour: colour('muted') }),
      ], { justify: 'flex-start', gap: 20 });
    },
  }),

  defineLayout({
    id: 'phone-detail', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'open',
    purpose: 'A detail screen for one thing: a picture if there is one, its name, one large figure, a line of text and a button.',
    avoidWhen: 'The screen shows several things (use phone-list), or the text runs past 200 characters.',
    slots: [
      { kind: 'picture', name: 'picture', required: false, hint: 'An optional picture across the top. Give it alt text.' },
      { kind: 'text', name: 'title', required: true, hint: 'The name of the thing, up to 30 characters.', max: 30, role: 'heading' },
      { kind: 'figure', name: 'figure', required: true, hint: 'One figure: value up to 6 characters, label up to 30.', max: 6, labelMax: 30 },
      { kind: 'text', name: 'body', required: false, hint: 'A short description, up to 140 characters.', max: 140, role: 'body' },
      { kind: 'text', name: 'cta', required: false, hint: 'The button, up to 20 characters.', max: 20 },
    ],
    build(c) {
      const figure = c.figures('figure', { role: 'figure', labelRole: 'body', colour: colour('ink'), labelColour: colour('muted') });
      return root(c, [
        picture(c, c.size.h * 0.32),
        body('info', [c.text('title', 'heading'), ...figure, c.text('body', 'body', { colour: colour('muted') })], { 'justify-content': 'flex-start', gap: px(18) }),
        button(c, 'cta'),
      ], { justify: 'space-between', gap: 20 });
    },
  }),

  defineLayout({
    id: 'phone-settings', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'dense',
    purpose: 'A settings screen: a heading and three to six options, each on its own row with a rule between.',
    avoidWhen: 'The options need controls the screen cannot draw, or an option needs more than 40 characters.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The screen heading, up to 30 characters.', max: 30, role: 'heading' },
      { kind: 'list', name: 'items', required: true, hint: 'Three to six options, up to 40 characters each.', max: 40, items: [3, 6] },
      { kind: 'text', name: 'footnote', required: false, hint: 'A note at the foot, up to 80 characters.', max: 80, role: 'small' },
    ],
    build(c) {
      const items = c.list('items', 'body', { colour: colour('ink') });
      const rows = items.map((item, i) => group(`option-${i}`, { display: 'flex', 'align-items': 'center', padding: `${px(26)} 0`, 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'min-width': '0' }, [item]));
      return root(c, [
        c.text('title', 'title'),
        group('options', stack(0, { flex: '1 1 auto', 'justify-content': 'flex-start' }), rows),
        group('foot-wrap', { 'margin-top': 'auto' }, [c.text('footnote', 'small', { colour: colour('muted') })]),
      ], { justify: 'flex-start', gap: 24 });
    },
  }),

  defineLayout({
    id: 'phone-activity', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'dense',
    purpose: 'A home screen: a greeting, a row of two or three figures, a short activity list and a bar of tabs at the foot.',
    avoidWhen: 'There are no figures and no activity to show (use phone-welcome), or there are more than four tabs.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The greeting, up to 30 characters.', max: 30, role: 'heading' },
      { kind: 'figure', name: 'figures', required: true, hint: 'Two or three figures: value up to 8 characters, label up to 24.', max: 8, labelMax: 24, items: [2, 3] },
      { kind: 'list', name: 'items', required: false, hint: 'Two to four recent items, up to 40 characters each.', max: 40, items: [2, 4] },
      { kind: 'list', name: 'tabs', required: false, hint: 'Three or four tab names, up to 12 characters each.', max: 12, items: [3, 4] },
    ],
    build(c) {
      const figures = c.figures('figures', { role: 'heading', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted') });
      const figureRow = figures.length ? group('figures', grid2(figures.length, c.size.gutter), figures.map((f) => withStyle(f, { padding: px(22), background: colour('surface'), 'border-radius': px(c.theme.radius.md) }))) : undefined;
      const items = c.list('items', 'body', { colour: colour('ink') });
      const list = items.length ? group('items', stack(0), items.map((it, i) => group(`recent-${i}`, { padding: `${px(22)} 0`, 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}` }, [it]))) : undefined;
      const tabs = c.list('tabs', 'label', { colour: colour('muted') });
      const tabBar = tabs.length ? group('tabs', { display: 'flex', 'justify-content': 'space-around', 'border-top': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'padding-top': px(12) }, tabs) : undefined;
      return root(c, [
        c.text('title', 'heading'),
        figureRow,
        list ? group('list-wrap', { 'margin-top': px(28), display: 'flex', 'flex-direction': 'column', flex: '1 1 auto' }, [list]) : undefined,
        tabBar ? group('tabs-wrap', { 'margin-top': px(16) }, [tabBar]) : undefined,
      ], { justify: 'flex-start', gap: 20 });
    },
  }),

  defineLayout({
    id: 'phone-question', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'open',
    purpose: 'A single question screen: a small kicker, the question large, the answer under it and one button.',
    avoidWhen: 'The screen asks for input (it has no fields), or the question is longer than 80 characters.',
    slots: [
      { kind: 'text', name: 'kicker', required: false, hint: 'A small label, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'question', required: true, hint: 'The question, up to 80 characters.', max: 80, role: 'title' },
      { kind: 'text', name: 'answer', required: false, hint: 'The answer, up to 200 characters.', max: 200, role: 'body' },
      { kind: 'text', name: 'cta', required: false, hint: 'The button, up to 20 characters.', max: 20 },
    ],
    build(c) {
      return root(c, [
        c.text('kicker', 'label', { colour: colour('accent') }),
        body('qa', [
          c.text('question', 'title'),
          bar('rule', '48px', c.theme.weight.heavy),
          c.text('answer', 'body', { colour: colour('muted') }),
        ], { 'justify-content': 'center', gap: px(22), 'align-items': 'flex-start' }),
        button(c, 'cta'),
      ], { justify: 'space-between', gap: 20 });
    },
  }),
];

function grid2(n: number, gap: number): Record<string, string> {
  return { display: 'grid', 'grid-template-columns': `repeat(${n}, minmax(0, 1fr))`, gap: px(gap) };
}

