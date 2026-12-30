/**
 * Web sections: 1440 wide, each a band that stacks with the others into one site. Every section shares the same side margin
 * (96 px), the same gutter (32 px) and the same vertical padding (96 px), so hero, features, numbers, prices, questions and
 * footer read as one page. Each section also has a 390 px version (size web-phone) laid out for a phone.
 */
import { colour, group, grid, px, row, words } from '../build';
import type { BuildCtx, Layout, SizeKey } from '../types';
import type { DesignElement } from '../../types';
import { frame, icon } from '../parts';
import { col, defineLayout, line, root, withStyle } from './common';

const SIZES: SizeKey[] = ['web', 'web-phone'];
const FEATURE_ICONS = ['bolt', 'shield', 'leaf', 'star'];

type Table = { columns: string[]; rows: string[][] };

const isPhone = (c: BuildCtx): boolean => c.size.key === 'web-phone';

/** A full-width band. The padding is the site's own; the band is as tall as its content. */
function band(c: BuildCtx, children: Array<DesignElement | undefined | false | null>, o: { paper?: string; ink?: string; justify?: 'flex-start' | 'center' | 'space-between'; gap?: number; extra?: Record<string, string>; flush?: boolean } = {}): DesignElement {
  const phone = isPhone(c);
  const vertical = o.flush ? 0 : phone ? 40 : 96;
  const horizontal = phone ? 20 : 96;
  const e = root(c, children, {
    pad: [vertical, horizontal],
    paper: o.paper ?? 'paper',
    ink: o.ink ?? 'ink',
    justify: o.justify ?? 'center',
    gap: o.gap ?? (phone ? 28 : 40),
  });
  return withStyle(e, { 'min-height': '0px', height: 'auto', ...(o.extra ?? {}) }) as DesignElement;
}

/** A button: the words on a pill of the accent colour, at least 48 px high so it is easy to touch on a phone. */
function pill(c: BuildCtx, name: string): DesignElement | undefined {
  const text = c.text(name, 'body', { colour: colour('on-accent'), align: 'center', weight: 600 });
  if (!text) return undefined;
  return group(`${name}-button`, {
    display: 'flex', 'align-items': 'center', 'justify-content': 'center', background: colour('accent'),
    'border-radius': px(c.theme.radius.pill), padding: `${px(14)} ${px(32)}`, 'min-height': px(48), 'box-sizing': 'border-box',
    'align-self': isPhone(c) ? 'stretch' : 'flex-start',
  }, [text]);
}

/** A picture box with the theme's corner. Closes up when there is no picture. */
function visual(c: BuildCtx, id: string, picture: DesignElement | undefined, height: number, share?: number): DesignElement | undefined {
  if (!picture) return undefined;
  return group(id, {
    display: 'flex', 'min-height': '0', 'min-width': '0', overflow: 'hidden', 'border-radius': px(c.theme.radius.lg),
    height: px(height), 'flex-shrink': '0', ...(share ? { width: `${share}%`, flex: `0 0 ${share}%` } : {}),
  }, [picture]);
}

/** A dot pattern behind a band: small dots in the line colour on the paper. */
const DOTS: Record<string, string> = {
  'background-image': `radial-gradient(circle at 2px 2px, ${colour('line')} 1.5px, transparent 1.8px)`,
  'background-size': '28px 28px',
};

/** A check mark and one line of words, for a point in a list. */
function point(c: BuildCtx, id: string, item: DesignElement, colourName = 'accent'): DesignElement {
  return group(id, row(14, { 'align-items': 'flex-start' }), [icon(`${id}-tick`, 'check', { size: 24, colourName }), item])!;
}

/** A price such as "$22 a week": the amount at heading size, the period beneath it in small type, so it never wraps mid-price. */
function priceLine(id: string, text: string, c: BuildCtx, ink: string): DesignElement | undefined {
  const m = /^(\S+)\s+(.+)$/.exec(text.trim());
  if (!m) return words(`${id}-price`, 'heading', text, c.theme, c.scale, 0, { colour: ink });
  return col(`${id}-price`, [
    withStyle(words(`${id}-amount`, 'heading', m[1]!, c.theme, c.scale, 0, { colour: ink }), { 'white-space': 'nowrap' }),
    words(`${id}-period`, 'small', m[2]!, c.theme, c.scale, 0, { colour: ink }),
  ], 4, { 'align-items': 'flex-start' });
}

export const WEB_LAYOUTS: Layout[] = [
  defineLayout({
    id: 'web-nav', family: 'web', sizes: SIZES, defaultSize: 'web', density: 'dense',
    purpose: 'The top bar of a site: the name on the left, a few links and one button on the right. On a phone, the name and a menu button.',
    avoidWhen: 'The site has more than five top-level links (put the rest in web-footer), or there is no name to show.',
    slots: [
      { kind: 'text', name: 'nav_brand', required: true, hint: 'The name of the business, up to 24 characters.', max: 24, role: 'lead' },
      { kind: 'list', name: 'nav_links', required: false, hint: 'Three to five links, up to 22 characters each.', max: 22, items: [3, 5] },
      { kind: 'text', name: 'nav_cta', required: false, hint: 'The button, up to 20 characters.', max: 20 },
    ],
    build(c) {
      const brand = c.text('nav_brand', 'lead', { weight: 700 });
      const rule = `${c.theme.weight.hairline}px solid ${colour('line')}`;
      if (isPhone(c)) {
        const menu = group('nav-menu', { width: px(48), height: px(48), display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0' }, [icon('nav-menu-icon', 'menu', { size: 26 })]);
        const phoneLinks = c.list('nav_links', 'body', { colour: colour('ink') });
        const linkWrap = phoneLinks.length ? group('nav-links', { display: 'flex', 'flex-wrap': 'wrap', gap: px(10) }, phoneLinks.map((l) => withStyle(l, { padding: `${px(8)} ${px(12)}`, background: colour('surface'), 'border-radius': px(c.theme.radius.pill) }) as DesignElement)) : undefined;
        return band(c, [line('nav-row', [brand, menu], 0, { 'justify-content': 'space-between', 'align-items': 'center' }), linkWrap, pill(c, 'nav_cta')], {
          flush: true, gap: 14, extra: { padding: `${px(10)} ${px(20)} ${px(14)}`, 'border-bottom': rule },
        });
      }
      const links = c.list('nav_links', 'body', { colour: colour('ink') });
      const linkRow = links.length ? line('nav-links', links, 36, { 'align-items': 'center' }) : undefined;
      return band(c, [line('nav-row', [brand, linkRow, pill(c, 'nav_cta')], 40, { 'justify-content': 'space-between', 'align-items': 'center' })], {
        flush: true, extra: { padding: `${px(24)} ${px(96)}`, 'border-bottom': rule },
      });
    },
  }),

  defineLayout({
    id: 'web-hero', family: 'web', sizes: SIZES, defaultSize: 'web', density: 'open',
    purpose: 'The top of a landing page: a large headline and one line with a button, with a product picture beside them when there is one.',
    avoidWhen: 'The headline is longer than 60 characters, or the page has no picture and needs a stronger title (use web-hero-centre).',
    slots: [
      { kind: 'text', name: 'hero_kicker', required: false, hint: 'A label above the headline, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'hero_title', required: true, hint: 'The headline, up to 60 characters.', max: 60, role: 'hero' },
      { kind: 'text', name: 'hero_lead', required: false, hint: 'One or two sentences, up to 200 characters.', max: 200, role: 'lead' },
      { kind: 'text', name: 'hero_cta', required: false, hint: 'The button, up to 24 characters.', max: 24 },
      { kind: 'picture', name: 'hero_picture', required: false, hint: 'An optional picture beside the words, or above them on a phone. Give it alt text.' },
    ],
    build(c) {
      const picture = c.picture('hero_picture', { id: 'hero-picture' });
      const text = col('hero-text', [
        c.text('hero_kicker', 'label', { colour: colour('accent') }),
        c.text('hero_title', 'hero'),
        c.text('hero_lead', 'lead', { colour: colour('muted') }),
        pill(c, 'hero_cta'),
      ], isPhone(c) ? 18 : 28, { 'justify-content': 'center', 'align-items': 'flex-start', flex: '1 1 0', 'min-width': '0' });
      if (isPhone(c)) return band(c, [visual(c, 'hero-visual', picture, 300), text], { justify: 'flex-start', extra: { padding: `${px(24)} ${px(20)} ${px(40)}` } });
      return band(c, [line('hero-body', [text, visual(c, 'hero-visual', picture, 560, 30)], 96, { 'align-items': 'center' })], { justify: 'center' });
    },
  }),

  defineLayout({
    id: 'web-hero-centre', family: 'web', sizes: SIZES, defaultSize: 'web', density: 'open',
    purpose: 'A centred hero over a soft dot pattern: a headline, one line and a button in the middle of the band. For a site with no product picture.',
    avoidWhen: 'The site has a product picture to show (use web-hero), or the headline is longer than 60 characters.',
    slots: [
      { kind: 'text', name: 'centre_kicker', required: false, hint: 'A label above the headline, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'centre_title', required: true, hint: 'The headline, up to 60 characters.', max: 60, role: 'hero' },
      { kind: 'text', name: 'centre_lead', required: false, hint: 'One or two sentences, up to 200 characters.', max: 200, role: 'lead' },
      { kind: 'text', name: 'centre_cta', required: false, hint: 'The button, up to 24 characters.', max: 24 },
      { kind: 'text', name: 'centre_note', required: false, hint: 'A small note under the button, up to 60 characters.', max: 60, role: 'small' },
    ],
    build(c) {
      const column = col('centre-text', [
        c.text('centre_kicker', 'label', { colour: colour('accent'), align: 'center' }),
        c.text('centre_title', 'hero', { align: 'center' }),
        c.text('centre_lead', 'lead', { colour: colour('muted'), align: 'center' }),
        group('centre-action', { display: 'flex', 'flex-direction': 'column', 'align-items': 'center', gap: px(16) }, [
          pill(c, 'centre_cta'),
          c.text('centre_note', 'small', { colour: colour('muted'), align: 'center' }),
        ]),
      ], isPhone(c) ? 18 : 28, { 'align-items': 'center', 'max-width': px(isPhone(c) ? 350 : 960), margin: '0 auto' });
      return band(c, [column], { extra: { ...DOTS, padding: `${px(isPhone(c) ? 64 : 136)} ${px(isPhone(c) ? 20 : 96)}` } });
    },
  }),

  defineLayout({
    id: 'web-features', family: 'web', sizes: SIZES, defaultSize: 'web', density: 'dense',
    purpose: 'A features section: a heading and three or four features on uneven cards, each with an icon, a short name and one line of text.',
    avoidWhen: 'There are more than four features, or a feature needs more than 120 characters.',
    slots: [
      { kind: 'text', name: 'features_title', required: true, hint: 'The section heading, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'figure', name: 'features_items', required: true, hint: 'Three or four features: value is the name (up to 24 characters), label one line (up to 120).', max: 24, labelMax: 120, items: [3, 4] },
    ],
    build(c) {
      const figures = c.figures('features_items', { role: 'lead', labelRole: 'body', colour: colour('ink'), labelColour: colour('muted') });
      const cards = figures.map((f, i) => group(`feature-card-${i}`, {
        display: 'flex', 'flex-direction': 'column', gap: px(20), background: colour('surface'), 'border-radius': px(c.theme.radius.lg),
        padding: px(isPhone(c) ? 24 : 36), 'min-width': '0', 'box-sizing': 'border-box', flex: '1 1 0',
      }, [icon(`feature-icon-${i}`, FEATURE_ICONS[i % FEATURE_ICONS.length]!, { size: 40, colourName: 'accent' }), f])!);
      const title = c.text('features_title', 'title');
      if (isPhone(c)) return band(c, [title, col('feature-cards', cards, 16)], { justify: 'flex-start' });
      const rows = cards.length === 4
        ? [line('feature-row-1', [withStyle(cards[0], { flex: '1.4 1 0' }), withStyle(cards[1], { flex: '1 1 0' })], 32), line('feature-row-2', [withStyle(cards[2], { flex: '1 1 0' }), withStyle(cards[3], { flex: '1.4 1 0' })], 32)]
        : [line('feature-row-1', [withStyle(cards[0], { flex: '1.5 1 0' }), withStyle(cards[1], { flex: '1 1 0' })], 32), line('feature-row-2', [withStyle(cards[2], { flex: '1 1 0' })], 32)];
      return band(c, [title, col('feature-grid', rows, 32)], { justify: 'center' });
    },
  }),

  ...(['left', 'right'] as const).map((side) => defineLayout({
    id: `web-picture-${side}`, family: 'web', sizes: SIZES, defaultSize: 'web', density: 'open',
    purpose: `A picture and words side by side, with the picture on the ${side}. The words hold a heading, a line and up to three points with a button.`,
    avoidWhen: `The page has no picture to show, or the heading is longer than 60 characters${side === 'left' ? '' : ' (web-picture-left has the same content the other way round)'}.`,
    slots: [
      { kind: 'text', name: 'pic_kicker', required: false, hint: 'A label above the heading, up to 32 characters.', max: 32 },
      { kind: 'text', name: 'pic_title', required: true, hint: 'The heading, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'pic_lead', required: false, hint: 'One or two sentences, up to 200 characters.', max: 200, role: 'lead' },
      { kind: 'list', name: 'pic_points', required: false, hint: 'Two to three points, up to 90 characters each.', max: 90, items: [2, 3] },
      { kind: 'text', name: 'pic_cta', required: false, hint: 'The button, up to 24 characters.', max: 24 },
      { kind: 'picture', name: 'pic_picture', required: false, hint: 'The picture. Give it alt text. Without one the words take the full width.' },
    ],
    build(c) {
      const picture = c.picture('pic_picture', { id: 'pic-picture' });
      const points = c.list('pic_points', 'body', { colour: colour('ink') }).map((p, i) => point(c, `pic-point-${i}`, p));
      const text = col('pic-text', [
        c.text('pic_kicker', 'label', { colour: colour('accent') }),
        c.text('pic_title', 'title'),
        c.text('pic_lead', 'lead', { colour: colour('muted') }),
        points.length ? col('pic-points', points, 14) : undefined,
        pill(c, 'pic_cta'),
      ], isPhone(c) ? 18 : 26, { 'justify-content': 'center', 'align-items': 'flex-start', flex: '1 1 0', 'min-width': '0' });
      if (isPhone(c)) return band(c, [visual(c, 'pic-visual', picture, 280), text], { justify: 'flex-start' });
      const media = visual(c, 'pic-visual', picture, 560, 50);
      return band(c, [line('pic-body', side === 'left' ? [media, text] : [text, media], 96, { 'align-items': 'center' })], { justify: 'center' });
    },
  })),

  defineLayout({
    id: 'web-numbers', family: 'web', sizes: SIZES, defaultSize: 'web', density: 'open',
    purpose: 'A numbers band in the accent colour: three or four large figures with their labels, and a short heading above them.',
    avoidWhen: 'There are no numbers to show, or a figure needs more than 8 characters.',
    slots: [
      { kind: 'text', name: 'numbers_title', required: false, hint: 'A short heading above the figures, up to 60 characters.', max: 60, role: 'heading' },
      { kind: 'figure', name: 'numbers_items', numeric: true, required: true, hint: 'Three or four figures: value up to 8 characters, label up to 40.', max: 8, labelMax: 40, items: [3, 4] },
    ],
    build(c) {
      const figures = c.figures('numbers_items', { role: 'title', labelRole: 'body', colour: colour('on-accent'), labelColour: colour('on-accent') });
      const cols = isPhone(c) ? 2 : figures.length;
      const numbers = group('numbers-grid', grid(`repeat(${cols}, minmax(0, 1fr))`, isPhone(c) ? 28 : 48), figures);
      return band(c, [c.text('numbers_title', 'heading', { colour: colour('on-accent') }), numbers], {
        paper: 'accent', ink: 'on-accent', extra: { padding: `${px(isPhone(c) ? 48 : 96)} ${px(isPhone(c) ? 20 : 96)}` },
      });
    },
  }),

  defineLayout({
    id: 'web-quote', family: 'web', sizes: SIZES, defaultSize: 'web', density: 'open',
    purpose: 'A quotation band: a portrait beside one short quotation, with the name and role of the person who said it.',
    avoidWhen: 'The quotation runs past 150 characters, or there is no name to give it (put the words in web-features instead).',
    slots: [
      { kind: 'text', name: 'quote_text', required: true, hint: 'The quotation, up to 150 characters.', max: 150, role: 'quote' },
      { kind: 'text', name: 'quote_name', required: false, hint: 'The name of the person, up to 40 characters.', max: 40, role: 'lead' },
      { kind: 'text', name: 'quote_role', required: false, hint: 'Their role or place, up to 60 characters.', max: 60, role: 'small' },
      { kind: 'picture', name: 'quote_portrait', required: false, hint: 'A portrait, cut to a circle. Give it alt text.' },
    ],
    build(c) {
      const portrait = c.picture('quote_portrait', { id: 'quote-portrait' });
      const portraitEl = portrait ? frame('quote-portrait-frame', c.theme, 'circle', portrait, isPhone(c) ? 96 : 168) : undefined;
      const text = col('quote-text', [
        c.text('quote_text', 'quote'),
        c.text('quote_name', 'lead', { weight: 700 }),
        c.text('quote_role', 'small', { colour: colour('muted') }),
      ], isPhone(c) ? 10 : 14, { 'justify-content': 'center', 'align-items': 'flex-start', flex: '1 1 0', 'min-width': '0' });
      return band(c, [line('quote-body', [portraitEl, text], isPhone(c) ? 20 : 56, { 'align-items': 'center' })], { paper: 'surface' });
    },
  }),

  defineLayout({
    id: 'web-prices', family: 'web', sizes: SIZES, defaultSize: 'web', density: 'dense',
    purpose: 'Price cards side by side: three plans, each with a name, a price and its features. The middle plan is raised and filled in the accent colour.',
    avoidWhen: 'There are not three plans, or a plan has more than six features (use a table on a page instead).',
    slots: [
      { kind: 'text', name: 'prices_title', required: true, hint: 'The section heading, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'table', name: 'prices_plans', required: true, hint: 'Three plans. Columns are the plan names (up to 24 characters). The first row is each price (up to 40 characters). The rows after are features (up to 40 characters each).', columns: [3, 3], rows: [2, 8], max: 40 },
    ],
    build(c) {
      const plans = c.content['prices_plans'] as Table | undefined;
      const title = c.text('prices_title', 'title');
      if (!plans) return band(c, [title]);
      const raised = plans.columns.length === 3 ? 1 : -1;
      const cards = plans.columns.map((name, i) => {
        const isRaised = i === raised;
        const ink = isRaised ? colour('on-accent') : colour('ink');
        const feats = plans.rows.slice(1).map((r, j) => point(c, `plan-${i}-feature-${j}`, words(`plan-${i}-feature-text-${j}`, 'body', r[i] ?? '', c.theme, c.scale, 0, { colour: ink }), isRaised ? 'on-accent' : 'accent'));
        return group(`plan-${i}`, {
          display: 'flex', 'flex-direction': 'column', gap: px(24), background: isRaised ? colour('accent') : colour('surface'),
          'border-radius': px(c.theme.radius.lg), padding: px(isPhone(c) ? 26 : 40), 'min-width': '0', flex: '1 1 0', 'box-sizing': 'border-box',
          ...(isRaised && !isPhone(c) ? { transform: `translateY(${px(-28)})` } : {}),
        }, [
          words(`plan-${i}-name`, 'lead', name, c.theme, c.scale, 0, { colour: ink, weight: 700 }),
          priceLine(`plan-${i}`, plans.rows[0]?.[i] ?? '', c, ink),
          col(`plan-${i}-features`, feats, 14),
        ])!;
      });
      const plansEl = isPhone(c) ? col('plan-cards', cards, 22) : line('plan-cards', cards, 32, { 'align-items': 'stretch' });
      return band(c, [title, plansEl], { justify: 'center' });
    },
  }),

  defineLayout({
    id: 'web-faq', family: 'web', sizes: SIZES, defaultSize: 'web', density: 'dense',
    purpose: 'A questions section: a heading and two to four questions, each with its answer beneath, in two columns on a desktop and one on a phone.',
    avoidWhen: 'There are more than four questions, or an answer runs past 200 characters.',
    slots: [
      { kind: 'text', name: 'faq_title', required: true, hint: 'The section heading, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'figure', name: 'faq_items', required: true, hint: 'Two to four questions: value is the question (up to 80 characters), label the answer (up to 200).', max: 80, labelMax: 200, items: [2, 4] },
    ],
    build(c) {
      const qs = c.figures('faq_items', { role: 'lead', labelRole: 'body', colour: colour('ink'), labelColour: colour('muted') });
      const cells = qs.map((q) => withStyle(q, { 'border-top': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'padding-top': px(24), 'min-width': '0' }) as DesignElement);
      const cols = isPhone(c) ? 1 : Math.min(2, Math.max(1, cells.length));
      const answers = group('faq-grid', grid(`repeat(${cols}, minmax(0, 1fr))`, 56, { 'row-gap': px(40) }), cells);
      return band(c, [c.text('faq_title', 'title'), answers], { justify: 'center' });
    },
  }),

  defineLayout({
    id: 'web-cta', family: 'web', sizes: SIZES, defaultSize: 'web', density: 'open',
    purpose: 'The closing call to action: one headline, one line, one button and a contact line, on a band of the surface colour.',
    avoidWhen: 'The page has no next step to offer, or the headline is longer than 60 characters.',
    slots: [
      { kind: 'text', name: 'cta_title', required: true, hint: 'The closing headline, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'text', name: 'cta_lead', required: false, hint: 'One line, up to 160 characters.', max: 160, role: 'lead' },
      { kind: 'text', name: 'cta_button', required: false, hint: 'The button, up to 24 characters.', max: 24 },
      { kind: 'text', name: 'cta_contact', required: false, hint: 'A contact line, up to 60 characters.', max: 60, role: 'small' },
    ],
    build(c) {
      const text = col('cta-text', [
        c.text('cta_title', 'title'),
        c.text('cta_lead', 'lead', { colour: colour('muted') }),
        pill(c, 'cta_button'),
        c.text('cta_contact', 'small', { colour: colour('muted') }),
      ], isPhone(c) ? 18 : 28, { 'align-items': 'flex-start', 'max-width': px(isPhone(c) ? 350 : 880) });
      return band(c, [text], { paper: 'surface' });
    },
  }),

  defineLayout({
    id: 'web-footer', family: 'web', sizes: SIZES, defaultSize: 'web', density: 'dense',
    purpose: 'The foot of a site: the name and one line, then up to four columns of links with headings, and a legal line at the bottom.',
    avoidWhen: 'The site has no links beyond the top bar, or there are more than four link columns.',
    slots: [
      { kind: 'text', name: 'footer_brand', required: true, hint: 'The name of the business, up to 24 characters.', max: 24, role: 'lead' },
      { kind: 'text', name: 'footer_tagline', required: false, hint: 'One line under the name, up to 120 characters.', max: 120, role: 'small' },
      { kind: 'table', name: 'footer_columns', required: false, hint: 'Two to four columns. The columns are the headings (up to 24 characters), the rows are links (up to 24 characters each), up to five rows.', columns: [2, 4], rows: [2, 5], max: 24 },
      { kind: 'text', name: 'footer_legal', required: false, hint: 'A legal line at the bottom, up to 100 characters.', max: 100, role: 'small' },
    ],
    build(c) {
      const table = c.content['footer_columns'] as Table | undefined;
      const brand = col('footer-brand', [
        c.text('footer_brand', 'lead', { weight: 700 }),
        c.text('footer_tagline', 'small', { colour: colour('muted') }),
      ], 12, { 'max-width': px(isPhone(c) ? 340 : 360) });
      const groups = table ? table.columns.map((head, i) => group(`footer-col-${i}`, { display: 'flex', 'flex-direction': 'column', gap: px(12), 'min-width': '0', flex: '0 1 auto' }, [
        words(`footer-head-${i}`, 'label', head, c.theme, c.scale, 0, { colour: colour('muted') }),
        ...table.rows.map((r, j) => words(`footer-link-${i}-${j}`, 'body', r[i] ?? '', c.theme, c.scale, 0, { colour: colour('ink') })),
      ])!) : [];
      const linkGrid = groups.length ? group('footer-links', isPhone(c) ? grid('repeat(2, minmax(0, 1fr))', 28, { 'row-gap': px(32) }) : { display: 'flex', 'flex-direction': 'row', gap: px(56), flex: '1 1 0', 'min-width': '0', 'justify-content': 'flex-end' }, groups) : undefined;
      const legal = c.text('footer_legal', 'small', { colour: colour('muted') });
      const bottom = legal ? withStyle(legal, { 'border-top': `${c.theme.weight.hairline}px solid ${colour('line')}`, 'padding-top': px(24) }) : undefined;
      const top = isPhone(c)
        ? col('footer-top', [brand, linkGrid], 36, { 'align-items': 'flex-start' })
        : line('footer-top', [brand, linkGrid], 96, { 'align-items': 'flex-start', 'justify-content': 'space-between' });
      return band(c, [top, bottom], {
        paper: 'paper', justify: 'space-between', gap: isPhone(c) ? 36 : 56,
        extra: { 'border-top': `${c.theme.weight.hairline}px solid ${colour('line')}` },
      });
    },
  }),

  defineLayout({
    id: 'web-steps', family: 'web', sizes: SIZES, defaultSize: 'web', density: 'dense',
    purpose: 'A how-it-works section: a heading and three to five numbered steps in a row, or a column on a phone.',
    avoidWhen: 'The steps depend on dates (use a timeline on a slide), or there are more than five steps.',
    slots: [
      { kind: 'text', name: 'steps_title', required: true, hint: 'The section heading, up to 60 characters.', max: 60, role: 'title' },
      { kind: 'list', name: 'steps_items', required: true, hint: 'Three to five steps, up to 70 characters each.', max: 70, items: [3, 5] },
    ],
    build(c) {
      const items = c.list('steps_items', 'lead', { colour: colour('ink') });
      const cells = items.map((item, i) => group(`step-${i}`, {
        display: 'flex', 'flex-direction': 'column', gap: px(18), 'border-top': `${c.theme.weight.rule}px solid ${colour('ink')}`,
        'padding-top': px(22), 'min-width': '0', flex: '1 1 0',
      }, [words(`step-no-${i}`, 'figure', String(i + 1).padStart(2, '0'), c.theme, c.scale, 0, { colour: colour('accent'), id: `step-no-${i}` }), item])!);
      const steps = isPhone(c) ? col('steps', cells, 26) : line('steps', cells, 40, { 'align-items': 'flex-start' });
      return band(c, [c.text('steps_title', 'title'), steps], { justify: 'center' });
    },
  }),
];
