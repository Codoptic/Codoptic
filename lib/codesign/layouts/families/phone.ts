/**
 * Phone screens: 390 by 844, with real app parts at real sizes. Each screen keeps the status bar (54 px) and the home
 * indicator (34 px) free. Nine screens for one small app: home, list, detail, form, empty, success, settings, chat and
 * sign-in. Tab bars carry icons where an app would have one.
 */
import { colour, el, group, px, words } from '../build';
import type { BuildCtx, Layout } from '../types';
import type { DesignElement } from '../../types';
import { icon } from '../parts';
import { iconFor } from '../icon-words';
import { body, col, defineLayout, root, withStyle } from './common';

type Pair = { value: string; label: string };

const STATUS_TOP = 54;
const HOME_AREA = 34;

/** A phone screen: the content down the page, a clear status bar at the top and a home-indicator area at the foot. */
function screen(c: BuildCtx, children: Array<DesignElement | undefined | false | null>, o: { justify?: 'flex-start' | 'center' | 'space-between'; gap?: number } = {}): DesignElement {
  const home = el('home-area', 'div', { height: px(HOME_AREA), 'flex-shrink': '0' });
  return withStyle(root(c, [...children, home], { pad: [STATUS_TOP, 22], justify: o.justify ?? 'flex-start', gap: o.gap ?? 18 }), { padding: `${px(STATUS_TOP)} ${px(22)} 0` })!;
}

/** The text of a button: the caller's own words, or a plain fallback label when the caller gave none. */
function buttonText(c: BuildCtx, name: string, fallback?: string): DesignElement | undefined {
  const o = { colour: colour('on-accent'), align: 'center' as const, weight: 600 };
  return c.text(name, 'body', o) ?? (fallback ? words(`${name}-text`, 'body', fallback, c.theme, c.scale, 0, o) : undefined);
}

/** A full-width button of the accent colour, 56 px high, with the id given. */
function actionButton(c: BuildCtx, id: string, text: DesignElement, extra: Record<string, string> = {}): DesignElement {
  return group(id, {
    display: 'flex', 'align-items': 'center', 'justify-content': 'center', background: colour('accent'),
    'border-radius': px(c.theme.radius.pill), 'min-height': px(56), 'align-self': 'stretch', 'box-sizing': 'border-box', padding: `0 ${px(24)}`,
    ...extra,
  }, [text])!;
}

/** A full-width button of the accent colour, 56 px high, from the slot named. Nothing is drawn when the slot is empty. */
function button(c: BuildCtx, name: string, o: { atFoot?: boolean } = {}): DesignElement | undefined {
  const text = buttonText(c, name);
  return text ? actionButton(c, `${name}-button`, text, o.atFoot ? { 'margin-top': 'auto' } : {}) : undefined;
}

/** The icon over a tab's label, from the tab's own words. A tab whose words name no icon gets the generic grid icon. */
function tabGlyph(i: number, label: string, on: boolean): DesignElement[] {
  const name = iconFor(label) ?? 'grid';
  return [icon(`tab-icon-${i}`, name, { size: 26, colourName: on ? 'accent' : 'muted' })];
}

/** A tab bar: an icon over a label for each tab, all on one line. The first tab is the current one. */
function tabBar(c: BuildCtx, tabs: string[]): DesignElement | undefined {
  if (tabs.length === 0) return undefined;
  const items = tabs.map((t, i) => {
    const on = i === 0;
    const ink = on ? colour('accent') : colour('muted');
    return group(`tab-${i}`, {
      display: 'flex', 'flex-direction': 'column', 'align-items': 'center', gap: px(4), 'min-height': px(48), 'min-width': px(44), flex: '1 1 0',
    }, [
      ...tabGlyph(i, t, on),
      withStyle(words(`tab-label-${i}`, 'label', t, c.theme, c.scale, 0, { colour: ink, align: 'center' }), { 'white-space': 'nowrap' }),
    ])!;
  });
  return group('tab-bar', {
    display: 'flex', 'flex-direction': 'row', 'justify-content': 'space-around', 'border-top': `${c.theme.weight.hairline}px solid ${colour('line')}`,
    'padding-top': px(10), 'align-self': 'stretch',
  }, items);
}

/** A field box: the label above, the entered value in a bordered box, and an optional error line under it. */
function field(c: BuildCtx, id: string, pair: Pair, o: { error?: boolean } = {}): DesignElement {
  const box = group(`${id}-box`, {
    display: 'flex', 'align-items': 'center', 'min-height': px(64), 'box-sizing': 'border-box', padding: `0 ${px(16)}`,
    border: `${o.error ? 2 : c.theme.weight.hairline}px solid ${colour(o.error ? 'danger' : 'line')}`, 'border-radius': px(c.theme.radius.md), background: colour('surface'),
  }, [words(`${id}-value`, 'body', pair.value, c.theme, c.scale, 0, { colour: colour('ink') })]);
  return group(id, { display: 'flex', 'flex-direction': 'column', gap: px(8), 'align-self': 'stretch' }, [
    words(`${id}-label`, 'small', pair.label, c.theme, c.scale, 0, { colour: colour('muted') }),
    box,
  ])!;
}

/** The fields of a screen from the caller's figures: each is a value and a label. */
function fieldsOf(c: BuildCtx, name: string, error?: boolean): DesignElement[] {
  const pairs = (c.content[name] as Pair[] | undefined) ?? [];
  return pairs.map((p, i) => field(c, `${name}-${i}`, p, { error: Boolean(error) && i === pairs.length - 1 }));
}

/** A row with a round icon, a name and a value on the right. */
function iconRow(c: BuildCtx, i: number, p: Pair, rowPad = 14): DesignElement {
  // The icon comes from the row's own words. A row whose words name no icon has no round badge at all.
  const glyph = iconFor(`${p.label} ${p.value}`);
  return group(`row-${i}`, {
    display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: px(14), padding: `${px(rowPad)} 0`,
    'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'align-self': 'stretch',
  }, [
    ...(glyph ? [group(`row-${i}-icon`, { width: px(44), height: px(44), 'border-radius': '50%', background: colour('surface'), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0' }, [
      icon(`row-${i}-glyph`, glyph, { size: 22, colourName: 'accent' }),
    ])] : []),
    words(`row-${i}-label`, 'body', p.label, c.theme, c.scale, 0, { colour: colour('ink'), id: `row-${i}-label` }),
    group(`row-${i}-value-wrap`, { 'margin-left': 'auto', display: 'flex' }, [words(`row-${i}-value`, 'body', p.value, c.theme, c.scale, 0, { colour: colour('ink'), weight: 600, align: 'right' })]),
  ])!;
}

/** The icon before a home-screen card, from the card's own words. A card whose words name no icon has none. */
function stackGlyph(i: number, words: string): DesignElement[] {
  const name = iconFor(words);
  return name ? [icon(`stack-icon-${i}`, name, { size: 24, colourName: 'accent' })] : [];
}

export const PHONE_LAYOUTS: Layout[] = [
  defineLayout({
    id: 'phone-home', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'dense',
    purpose: 'The home screen of an app: a greeting, one main card with its figure, a stack of cards below, and a tab bar with icons.',
    avoidWhen: 'The screen is a list of many rows (use phone-list), or there is no main figure to show.',
    slots: [
      { kind: 'text', name: 'ph_home_greeting', required: true, hint: 'The greeting, up to 30 characters.', max: 30, role: 'title' },
      { kind: 'figure', name: 'ph_home_main', required: true, hint: 'One figure for the main card: value up to 10 characters, label up to 30.', max: 10, labelMax: 30 },
      { kind: 'list', name: 'ph_home_stack', required: true, hint: 'Two to four quick cards, up to 40 characters each. Required: a home screen needs a next step under its main card.', max: 40, items: [2, 4] },
      { kind: 'list', name: 'ph_home_tabs', required: true, hint: 'Four tab names, up to 12 characters each. Required: a home screen sits on its tab bar.', max: 12, items: [4, 4] },
    ],
    build(c) {
      const main = c.figures('ph_home_main', { role: 'hero', labelRole: 'small', colour: colour('on-accent'), labelColour: colour('on-accent') })[0];
      const card = main ? group('main-card', {
        display: 'flex', 'flex-direction': 'column', 'justify-content': 'space-between', gap: px(10), background: colour('accent'), 'border-radius': px(c.theme.radius.lg),
        padding: px(24), 'min-height': px(240), 'align-self': 'stretch', 'box-sizing': 'border-box',
      }, [main]) : undefined;
      const stackWords = (c.content['ph_home_stack'] as string[] | undefined) ?? [];
      const stackItems = c.list('ph_home_stack', 'body', { colour: colour('ink') }).map((it, i) => group(`stack-card-${i}`, {
        display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: px(14), background: colour('surface'),
        'border-radius': px(c.theme.radius.md), padding: px(16), 'align-self': 'stretch', 'box-sizing': 'border-box',
      }, [...stackGlyph(i, stackWords[i] ?? ''), it])!);
      const stackEl = stackItems.length ? col('ph-stack', stackItems, 10) : undefined;
      return screen(c, [
        c.text('ph_home_greeting', 'hero'),
        card,
        stackEl,
        group('tabs-wrap', { 'margin-top': 'auto', 'align-self': 'stretch' }, [tabBar(c, (c.content['ph_home_tabs'] as string[] | undefined) ?? [])]),
      ]);
    },
  }),

  defineLayout({
    id: 'phone-list', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'dense',
    purpose: 'A list screen: a heading, a search field, three to eight rows, each with an icon, a name and a value on the right, and an add button in the thumb zone.',
    avoidWhen: 'Each row needs more than a name and one value (use phone-detail), there are fewer than three rows, or there are more than eight rows.',
    slots: [
      { kind: 'text', name: 'ph_list_title', required: true, hint: 'The screen heading, up to 30 characters.', max: 30, role: 'title' },
      { kind: 'text', name: 'ph_list_group', required: false, hint: 'A group heading over the rows, up to 30 characters.', max: 30, role: 'label' },
      { kind: 'text', name: 'ph_list_search', required: false, hint: 'The search field text, up to 30 characters.', max: 30, role: 'body' },
      { kind: 'text', name: 'ph_list_add', required: false, hint: 'The add button at the foot, up to 20 characters. Left out, it reads Add.', max: 20 },
      { kind: 'figure', name: 'ph_list_rows', required: true, hint: 'Three to eight rows: value up to 10 characters, label (the row name) up to 36. Fewer than three is not a list.', max: 10, labelMax: 36, items: [3, 8] },
    ],
    build(c) {
      const search = c.text('ph_list_search', 'body', { colour: colour('muted') });
      const searchBox = search ? group('search', {
        display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: px(10), 'min-height': px(48), 'box-sizing': 'border-box',
        padding: `0 ${px(16)}`, background: colour('surface'), 'border-radius': px(c.theme.radius.pill), 'align-self': 'stretch',
      }, [icon('search-icon', 'search', { size: 20, colourName: 'muted' }), search]) : undefined;
      const pairs = (c.content['ph_list_rows'] as Pair[] | undefined) ?? [];
      // Three or four rows are set larger, so a short list fills its share of the screen; six to eight rows tighten their padding.
      const rowPad = pairs.length <= 4 ? 28 : pairs.length > 5 ? 10 : 14;
      const rows = pairs.map((p, i) => iconRow(c, i, p, rowPad));
      return screen(c, [
        c.text('ph_list_title', 'hero'),
        searchBox,
        col('ph-rows-head', [c.text('ph_list_group', 'label', { colour: colour('muted') })], 0),
        col('ph-rows', rows, 0),
        actionButton(c, 'add-button', buttonText(c, 'ph_list_add', 'Add') as DesignElement, { 'margin-top': 'auto' }),
      ]);
    },
  }),

  defineLayout({
    id: 'phone-detail', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'open',
    purpose: 'A detail screen for one thing: a picture header, its name, one large figure, a short text and a full-width main button.',
    avoidWhen: 'The screen shows several things (use phone-list), or the text runs past 140 characters.',
    slots: [
      { kind: 'picture', name: 'ph_detail_picture', required: false, hint: 'An optional picture across the top, 40% of the screen. Without one, a colour block with an icon takes its place. Give it alt text.' },
      { kind: 'text', name: 'ph_detail_title', required: true, hint: 'The name of the thing, up to 30 characters.', max: 30, role: 'heading' },
      { kind: 'figure', name: 'ph_detail_figure', required: true, hint: 'One figure: value up to 6 characters, label up to 30.', max: 6, labelMax: 30 },
      { kind: 'text', name: 'ph_detail_body', required: false, hint: 'A short description, up to 140 characters.', max: 140, role: 'body' },
      { kind: 'text', name: 'ph_detail_cta', required: true, hint: 'The main button, up to 20 characters. Required: a detail screen with no action is a dead end.', max: 20 },
    ],
    build(c) {
      // The top 40% of the screen: the picture, or a colour block with a large icon from the name's own words.
      const visualHeight = Math.round(0.4 * 844);
      const picture = c.picture('ph_detail_picture', { id: 'detail-picture' });
      const name = (c.content['ph_detail_title'] as string | undefined) ?? '';
      const block = group('detail-visual', { height: px(visualHeight), display: 'flex', 'flex-shrink': '0', overflow: 'hidden', margin: `0 ${px(-22)} 0`, background: colour('surface'), 'align-items': 'center', 'justify-content': 'center' }, [
        picture ?? group('detail-badge', { width: px(152), height: px(152), 'border-radius': '50%', background: colour('accent'), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0' }, [
          icon('detail-icon', iconFor(name) ?? 'image', { size: 72, colourName: 'on-accent' }),
        ]),
      ]);
      const header = block;
      const figure = c.figures('ph_detail_figure', { role: 'hero', labelRole: 'body', colour: colour('ink'), labelColour: colour('muted') });
      const info = body('detail-info', [c.text('ph_detail_title', 'heading'), ...figure, c.text('ph_detail_body', 'body', { colour: colour('muted') })], { 'justify-content': 'flex-start', gap: px(16), 'align-items': 'flex-start' });
      const home = el('home-area', 'div', { height: px(HOME_AREA), 'flex-shrink': '0' });
      const cta = button(c, 'ph_detail_cta', { atFoot: true });
      return root(c, [header, info, cta, home], { pad: [header ? 0 : STATUS_TOP, 22], justify: 'flex-start', gap: 22 });
    },
  }),

  defineLayout({
    id: 'phone-form', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'dense',
    purpose: 'A form screen: a heading, labelled fields with entered values, an error under the last field, and a full-width button at the foot.',
    avoidWhen: 'The form has more than four fields (split it into steps), fewer than three, or it has no field to fill.',
    slots: [
      { kind: 'text', name: 'ph_form_title', required: true, hint: 'The screen heading, up to 30 characters.', max: 30, role: 'title' },
      { kind: 'figure', name: 'ph_form_fields', required: true, hint: 'Three to four fields: value is what is entered (up to 30 characters), label the field name (up to 24). Fewer than three leaves the screen empty.', max: 30, labelMax: 24, items: [3, 4] },
      { kind: 'text', name: 'ph_form_error', required: false, hint: 'An error about the last field, under it, up to 60 characters.', max: 60, role: 'small' },
      { kind: 'text', name: 'ph_form_cta', required: true, hint: 'The main button that sends the form, up to 20 characters. Required: a form nobody can send is broken.', max: 20 },
    ],
    build(c) {
      const hasError = c.has('ph_form_error');
      const errorLine = c.text('ph_form_error', 'small', { colour: colour('danger'), weight: 600 });
      const error = errorLine ? group('form-error', { display: 'flex', 'flex-direction': 'row', gap: px(8), 'align-items': 'center' }, [
        icon('form-error-icon', 'alert', { size: 20, colourName: 'danger' }), errorLine,
      ]) : undefined;
      const fields = fieldsOf(c, 'ph_form_fields', hasError);
      return screen(c, [
        c.text('ph_form_title', 'hero'),
        col('form-fields', [...fields, error], 18),
        button(c, 'ph_form_cta', { atFoot: true }),
      ], { gap: 26 });
    },
  }),

  defineLayout({
    id: 'phone-empty', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'open',
    purpose: 'An empty state: a plain icon in a round badge, a short title and a line, and one button to start.',
    avoidWhen: 'There is something to show already (use phone-list), or the title is longer than 40 characters.',
    slots: [
      { kind: 'text', name: 'ph_empty_title', required: true, hint: 'The title, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'text', name: 'ph_empty_lead', required: false, hint: 'One or two lines, up to 120 characters.', max: 120, role: 'body' },
      { kind: 'text', name: 'ph_empty_cta', required: false, hint: 'The button, up to 20 characters.', max: 20 },
    ],
    build(c) {
      const badge = group('empty-badge', { width: px(104), height: px(104), 'border-radius': '50%', background: colour('surface'), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0' }, [
        icon('empty-icon', 'list', { size: 46, colourName: 'accent' }),
      ]);
      return screen(c, [
        body('empty-body', [badge, c.text('ph_empty_title', 'title', { align: 'center' }), c.text('ph_empty_lead', 'body', { colour: colour('muted'), align: 'center' })], { 'align-items': 'center', gap: px(16) }),
        button(c, 'ph_empty_cta'),
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'phone-success', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'open',
    purpose: 'A success screen: a large tick, a title and a line, an optional figure such as an order number, and one button.',
    avoidWhen: 'The action failed or still needs the person to do something (use phone-form).',
    slots: [
      { kind: 'text', name: 'ph_success_title', required: true, hint: 'The title, up to 40 characters.', max: 40, role: 'title' },
      { kind: 'text', name: 'ph_success_lead', required: false, hint: 'One or two lines, up to 120 characters.', max: 120, role: 'body' },
      { kind: 'figure', name: 'ph_success_figure', required: false, hint: 'One figure, such as a reference: value up to 12 characters, label up to 30.', max: 12, labelMax: 30 },
      { kind: 'text', name: 'ph_success_cta', required: false, hint: 'The button, up to 20 characters.', max: 20 },
    ],
    build(c) {
      const tick = group('success-badge', { width: px(112), height: px(112), 'border-radius': '50%', background: colour('accent'), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0' }, [
        icon('success-icon', 'check-circle', { size: 60, colourName: 'on-accent' }),
      ]);
      const figure = c.figures('ph_success_figure', { role: 'heading', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted'), align: 'center' });
      return screen(c, [
        body('success-body', [tick, c.text('ph_success_title', 'title', { align: 'center' }), c.text('ph_success_lead', 'body', { colour: colour('muted'), align: 'center' }), ...figure], { 'align-items': 'center', gap: px(16) }),
        button(c, 'ph_success_cta'),
      ], { justify: 'space-between' });
    },
  }),

  defineLayout({
    id: 'phone-settings', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'dense',
    purpose: 'A settings screen: a heading and four to eight options, each on its own row with a switch on the right, in one or two groups.',
    avoidWhen: 'There are fewer than four options, an option needs a value picked from many choices (use a list), or an option needs more than 40 characters.',
    slots: [
      { kind: 'text', name: 'ph_settings_title', required: true, hint: 'The screen heading, up to 30 characters.', max: 30, role: 'title' },
      { kind: 'text', name: 'ph_settings_group', required: true, hint: 'A group heading over the first group of options, up to 30 characters. Required: it names what the options are about.', max: 30, role: 'label' },
      { kind: 'list', name: 'ph_settings_items', required: true, hint: 'Four to eight options, up to 40 characters each, in one or two groups. Fewer than four is not a settings screen.', max: 40, items: [4, 8] },
      { kind: 'text', name: 'ph_settings_note', required: false, hint: 'A note at the foot, up to 80 characters.', max: 80, role: 'small' },
    ],
    build(c) {
      const items = c.list('ph_settings_items', 'body', { colour: colour('ink') });
      const rows = items.map((item, i) => {
        const on = i % 2 === 0;
        const knob = el(`switch-${i}-knob`, 'div', { width: px(26), height: px(26), 'border-radius': '50%', background: colour('paper'), 'flex-shrink': '0' });
        const track = group(`switch-${i}-track`, {
          width: px(52), height: px(32), 'border-radius': px(16), background: colour(on ? 'accent' : 'line'), display: 'flex', 'align-items': 'center',
          'justify-content': on ? 'flex-end' : 'flex-start', padding: px(3), 'box-sizing': 'border-box', 'flex-shrink': '0',
        }, [knob]);
        const sw = group(`switch-${i}`, { width: px(52), height: px(44), display: 'flex', 'align-items': 'center', 'flex-shrink': '0' }, [track]);
        // Four options are set taller, so the two groups fill their share of the screen; eight options keep the tighter row.
        return group(`option-${i}`, {
          display: 'flex', 'flex-direction': 'row', 'align-items': 'center', 'justify-content': 'space-between', gap: px(12),
          'min-height': px(items.length <= 4 ? 72 : 56), 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'align-self': 'stretch',
        }, [item, sw])!;
      });
      // Four or more options split into two groups, with a space between them, so the screen reads as sections.
      const half = Math.ceil(rows.length / 2);
      const groups = rows.length >= 4 ? [rows.slice(0, half), rows.slice(half)] : [rows];
      // Each group sits on a panel, so a short list still reads as a finished screen rather than loose lines.
      const groupEls = groups.map((g, gi) => col(`settings-group-${gi}`, g, 0, {
        background: colour('surface'), 'border-radius': px(c.theme.radius.lg), padding: `0 ${px(16)}`, 'box-sizing': 'border-box',
      }));
      return screen(c, [
        c.text('ph_settings_title', 'hero'),
        col('ph-options-head', [c.text('ph_settings_group', 'label', { colour: colour('muted') })], 0),
        col('ph-options', groupEls, 40),
        c.text('ph_settings_note', 'small', { colour: colour('muted') }),
      ]);
    },
  }),

  defineLayout({
    id: 'phone-chat', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'dense',
    purpose: 'A chat screen: a header with the name, a day label, messages in bubbles that alternate sides from the top, and a message field with a send button at the foot.',
    avoidWhen: 'The conversation has more than five messages (show the latest only), fewer than four, or a message runs past 120 characters.',
    slots: [
      { kind: 'text', name: 'ph_chat_title', required: true, hint: 'The name of the person or group, up to 30 characters.', max: 30, role: 'heading' },
      { kind: 'list', name: 'ph_chat_messages', required: true, hint: 'Four to five messages, up to 120 characters each, oldest first. Fewer than four is not a conversation yet.', max: 120, items: [4, 5] },
      { kind: 'text', name: 'ph_chat_input', required: false, hint: 'The message field text, up to 30 characters.', max: 30, role: 'body' },
    ],
    build(c) {
      const header = group('chat-header', { display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: px(12), 'min-height': px(48), 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'padding-bottom': px(12) }, [
        group('chat-back', { width: px(44), height: px(44), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0', margin: `0 ${px(-10)} 0 ${px(-10)}` }, [withStyle(icon('chat-back-icon', 'chevron-right', { size: 24, colourName: 'accent' }), { transform: 'rotate(180deg)' })])!,
        c.text('ph_chat_title', 'heading'),
      ]);
      const bubbles = c.list('ph_chat_messages', 'body', { colour: colour('ink') }).map((m, i) => {
        const mine = i % 2 === 1;
        return group(`bubble-${i}`, {
          background: colour(mine ? 'accent' : 'surface'), 'border-radius': px(c.theme.radius.lg), padding: `${px(12)} ${px(16)}`,
          'max-width': '82%', 'align-self': mine ? 'flex-end' : 'flex-start', 'box-sizing': 'border-box',
        }, [withStyle(m, { color: mine ? colour('on-accent') : colour('ink') }) as DesignElement])!;
      });
      const day = group('chat-day', { 'align-self': 'stretch', display: 'flex', 'justify-content': 'center' }, [
        words('chat-day-label', 'small', 'Today', c.theme, c.scale, 0, { colour: colour('muted'), align: 'center' }),
      ]);
      const thread = group('chat-thread', { display: 'flex', 'flex-direction': 'column', gap: px(10) }, bubbles);
      const inputText = c.text('ph_chat_input', 'body', { colour: colour('muted') });
      const input = group('chat-input', {
        display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: px(10), 'align-self': 'stretch', 'min-height': px(56),
      }, [
        group('chat-field', { flex: '1 1 0', display: 'flex', 'align-items': 'center', 'min-height': px(48), padding: `0 ${px(16)}`, 'box-sizing': 'border-box', 'border-radius': px(c.theme.radius.pill), background: colour('surface') }, [inputText ?? words('chat-field-empty', 'body', ' ', c.theme, c.scale, 0, {})]),
        group('chat-send', { width: px(48), height: px(48), 'border-radius': '50%', background: colour('accent'), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0' }, [icon('chat-send-icon', 'send', { size: 22, colourName: 'on-accent' })]),
      ]);
      return screen(c, [header, day, thread, withStyle(input, { 'margin-top': 'auto' })], { justify: 'flex-start', gap: 16 });
    },
  }),

  defineLayout({
    id: 'phone-signin', family: 'phone', sizes: ['phone'], defaultSize: 'phone', density: 'open',
    purpose: 'A sign-in screen: a title and a line, an email and a password field, one full-width button and a text link under it.',
    avoidWhen: 'The app has no account to sign into, or the screen needs more than two fields.',
    slots: [
      { kind: 'text', name: 'ph_signin_title', required: true, hint: 'The title, up to 30 characters.', max: 30, role: 'title' },
      { kind: 'text', name: 'ph_signin_lead', required: false, hint: 'One line under the title, up to 100 characters.', max: 100, role: 'body' },
      { kind: 'figure', name: 'ph_signin_fields', required: true, hint: 'Two fields: value is the placeholder (up to 30 characters), label the field name (up to 24).', max: 30, labelMax: 24, items: [2, 2] },
      { kind: 'text', name: 'ph_signin_cta', required: true, hint: 'The sign-in button, up to 20 characters. Required: a sign-in nobody can submit is broken.', max: 20 },
      { kind: 'text', name: 'ph_signin_link', required: false, hint: 'A text link under the button, up to 40 characters.', max: 40, role: 'small' },
    ],
    build(c) {
      const link = c.text('ph_signin_link', 'small', { colour: colour('accent'), align: 'center', weight: 600 });
      // The app's mark, drawn as a round badge, sits above the group, and the group is centred on the screen.
      const mark = group('signin-mark', { width: px(88), height: px(88), 'border-radius': '50%', background: colour('accent'), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0', 'align-self': 'center' }, [
        icon('signin-mark-icon', 'user', { size: 40, colourName: 'on-accent' }),
      ]);
      return screen(c, [
        mark,
        col('signin-head', [c.text('ph_signin_title', 'title'), c.text('ph_signin_lead', 'body', { colour: colour('muted') })], 10, { 'align-items': 'flex-start' }),
        col('signin-fields', fieldsOf(c, 'ph_signin_fields'), 18),
        button(c, 'ph_signin_cta'),
        link,
      ], { justify: 'center', gap: 22 });
    },
  }),
];

