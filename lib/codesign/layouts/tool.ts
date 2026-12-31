/**
 * The one tool description the model sees. It lists layouts by family in short lines and says how to call the fill
 * function. Kept under 900 tokens (about 3,000 characters); a test enforces the budget and that every layout is listed.
 */
import { LAYOUTS } from './catalogue';
import type { Family } from './types';

const SHORT: Record<string, string> = {
  'slide-colour-edge': 'title on a colour edge',
  'slide-giant-word': 'one huge word or figure',
  'slide-picture-band': 'picture, words on a band',
  'slide-card-grid': 'uneven cards, tall picture',
  'slide-dark-metric': 'dark, big number, trend',
  'slide-chart-hero': 'chart with one takeaway',
  'slide-steps-icons': 'three steps',
  'slide-before-after': '',
  'slide-quote-initials': 'large quote, initials badge',
  'slide-agenda-rows': 'numbered rows',
  'slide-wall-facts': 'four to six big facts',
  'slide-closing-action': 'closing ask, one action',
  'slide-cover-split': 'picture beside',
  'slide-cover-centre': 'no picture',
  'slide-cover-bleed': 'accent field',
  'slide-section': 'divider',
  'slide-statement': 'one point',
  'slide-table': 'table, two to four rows',
  'slide-team': 'two to four people, roles',
  'report-summary': 'figures, a chart, commentary',
  'report-cover': 'colour field',
  'report-text': 'text in columns, pull quote',
  'report-chart': 'finding, chart, table',
  'report-table': 'table, up to 16 rows',
  'report-closing': 'dated next steps and owners',
  'report-memo': 'label column, sections',
  'poster-type': 'title full width, type only',
  'poster-arch': 'circle picture, date, place',
  'poster-blocks': 'colour blocks, title, date',
  'poster-drawing': 'drawn motif, title, lead',
  'poster-agenda': 'header, numbered rows',
  'poster-details': 'title, date, rows, foot',
  'poster-picture': 'picture, title band',
  'poster-notice': 'one message, one action',
  'social-announce': 'news and action',
  'social-quote': '',
  'social-stat': '',
  'social-offer': 'offer, price and end date',
  'social-event': 'event with a date block',
  'social-picture': 'picture with one short line',
  'social-tips': 'one board of a carousel',
  'phone-home': 'greeting, card, tabs',
  'phone-list': 'search, rows with values',
  'phone-detail': 'picture header, figure, button',
  'phone-form': 'labelled fields, error, button',
  'phone-empty': 'empty state, one button',
  'phone-success': 'done tick, one button',
  'phone-settings': 'options with switches',
  'phone-chat': 'chat bubbles and message field',
  'phone-signin': 'two fields and a button',
  'web-nav': 'top bar: name, links, button',
  'web-hero': 'headline with a picture',
  'web-hero-centre': 'centred, no picture',
  'web-features': 'three or four feature cards',
  'web-picture-left': '',
  'web-picture-right': '',
  'web-numbers': 'accent band of big figures',
  'web-quote': 'quotation band, portrait',
  'web-prices': 'three price cards',
  'web-faq': 'two to four questions',
  'web-cta': 'closing band, one button',
  'web-footer': 'name, link columns, legal line',
  'web-page': 'whole page, all sections',
  'web-steps': 'three to five numbered steps',
  'dashboard-overview': 'figures, charts, table',
  'dashboard-metric': 'one metric in depth',
  'dashboard-split': 'figures column, chart, table',
  'dashboard-grid': 'two charts, table, alerts',
  'price-list': '4 to 30 priced items',
  'price-menu': 'two priced sections',
  'certificate-classic': 'framed, upright or wide',
  'certificate-award': 'award band, wide',
};

const FAMILIES: Family[] = ['slide', 'report', 'poster', 'social', 'phone', 'web', 'dashboard', 'price', 'certificate'];

export function toolLines(): string[] {
  const lines: string[] = [];
  for (const family of FAMILIES) {
    // No family headings or dashes: each id starts with its family, and the model pays for every character on every turn. An id that says it all has no words after it.
    for (const l of LAYOUTS.filter((item) => item.family === family)) lines.push([l.id, SHORT[l.id] ?? l.purpose.split('.')[0]].filter(Boolean).join(': '));
  }
  return lines;
}

export const TOOL_DESCRIPTION = [
  "Build a board: pick a layout, fill its slots with words. Never write HTML.",
  "fill(layout, theme, size?, content): text; list; figure: {value,label}[]; chart: {kind:'bars'|'line'|'donut',labels,values}; table: {columns,rows}; picture: {asset,alt}.",
  "Leave out an optional slot. Over-long text is refused with the count to cut.",
  "Use only the user's words and numbers.",
  ...toolLines(),
].join("\n");
