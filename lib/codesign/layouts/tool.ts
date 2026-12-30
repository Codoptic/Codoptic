/**
 * The one tool description the model sees. It lists layouts by family in short lines and says how to call the fill
 * function. Kept under 900 tokens (about 3,000 characters); a test enforces the budget and that every layout is listed.
 */
import { LAYOUTS } from './catalogue';
import type { Family } from './types';

const SHORT: Record<string, string> = {
  'slide-colour-edge': 'title on a colour block edge',
  'slide-giant-word': 'one huge word or number',
  'slide-picture-band': 'picture, words on a calm band',
  'slide-card-grid': 'uneven cards',
  'slide-dark-metric': 'dark board, bright number',
  'slide-chart-hero': 'chart with a takeaway',
  'slide-steps-icons': 'three icon steps',
  'slide-before-after': 'before and after, two colours',
  'slide-quote-initials': 'large quote, initials badge',
  'slide-agenda-rows': 'numbered agenda rows',
  'slide-closing-action': 'closing ask as one action',
  'slide-cover-split': 'cover with a picture beside',
  'slide-cover-centre': 'cover, centred, no picture',
  'slide-cover-bleed': 'cover on an accent field',
  'slide-section': 'section divider, big index',
  'slide-table': 'table of two to five rows',
  'slide-team': 'two to four people, roles',
  'report-summary': 'key figures, chart, commentary',
  'report-chart': 'chart and table with a finding',
  'report-memo': 'memo with label column',
  'poster-event': 'event title, date, place',
  'poster-offer': 'one large figure and offer',
  'poster-quote': 'quotation set very large',
  'poster-agenda': 'three to five numbered items',
  'poster-picture': 'picture on top, title below',
  'social-quote': 'quotation for a feed',
  'social-stat': 'one number and its meaning',
  'social-announce': 'announcement, optional picture',
  'social-tips': 'two to four tips',
  'phone-home': 'greeting, main card, tabs',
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
  'web-hero-centre': 'centred headline, dot pattern',
  'web-features': 'three or four feature cards',
  'web-picture-left': 'picture left',
  'web-picture-right': 'picture right',
  'web-numbers': 'accent band of big figures',
  'web-quote': 'quotation band, portrait',
  'web-prices': 'three price cards',
  'web-faq': 'two to four questions',
  'web-cta': 'closing band, one button',
  'web-footer': 'name, link columns, legal line',
  'web-steps': 'three to five numbered steps',
  'dashboard-overview': 'figures, charts, table',
  'dashboard-metric': 'one metric in depth',
  'dashboard-split': 'figures column, chart, table',
  'dashboard-grid': 'two charts, table, alerts',
  'price-list': 'single column of price rows',
  'price-menu': 'two priced sections',
  'certificate-classic': 'framed certificate, two signatures',
  'certificate-award': 'award, accent band',
};

const FAMILIES: Family[] = ['slide', 'report', 'poster', 'social', 'phone', 'web', 'dashboard', 'price', 'certificate'];

export function toolLines(): string[] {
  const lines: string[] = [];
  for (const family of FAMILIES) {
    const items = LAYOUTS.filter((l) => l.family === family);
    lines.push(`${family}:`);
    for (const l of items) lines.push(`- ${l.id}: ${SHORT[l.id] ?? l.purpose.split('.')[0]}`);
  }
  return lines;
}

export const TOOL_DESCRIPTION = [
  "Build a board: pick a layout, fill its slots with words. Never write HTML.",
  "fill(layout, theme, size?, content): text: string; list: string[]; figure: {value,label}[]; chart: {kind:'bars'|'line'|'donut',labels,values}; table: {columns,rows}; picture: {asset,alt}.",
  "Leave out an optional slot to close it up. Over-long text is refused with the count to cut.",
  "Use only the user's words and numbers. Invent nothing.",
  ...toolLines(),
].join("\n");
