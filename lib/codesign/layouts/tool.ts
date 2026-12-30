/**
 * The one tool description the model sees. It lists layouts by family in short lines and says how to call the fill
 * function. Kept under 900 tokens (about 3,000 characters); a test enforces the budget and that every layout is listed.
 */
import { LAYOUTS } from './catalogue';
import type { Family } from './types';

const SHORT: Record<string, string> = {
  'slide-colour-edge': 'title across a colour block edge',
  'slide-giant-word': 'one word or number that runs off the board',
  'slide-picture-band': 'picture with words on a calm band',
  'slide-card-grid': 'uneven cards: large, two small, tall',
  'slide-dark-metric': 'dark board, bright number, sparkline',
  'slide-chart-hero': 'chart two thirds wide, takeaway beside it',
  'slide-steps-icons': 'three icon steps joined by a line',
  'slide-before-after': 'before and after split in two colours',
  'slide-quote-initials': 'large quote, round initials badge',
  'slide-agenda-rows': 'numbered agenda rows across the full width',
  'slide-closing-action': 'closing ask as one large action',
  'slide-cover-split': 'cover with a picture beside it',
  'slide-cover-centre': 'cover, centred title, no picture',
  'slide-cover-bleed': 'cover on a full accent field',
  'slide-section': 'section divider with a big index',
  'slide-table': 'a table of two to five rows',
  'slide-team': 'two to four people with roles',
  'report-summary': 'key figures, a chart and commentary',
  'report-chart': 'a chart and table with the finding',
  'report-memo': 'a memo with a label column and sections',
  'poster-event': 'event title, date, place, call to action',
  'poster-offer': 'one very large figure and its offer',
  'poster-quote': 'a quotation set very large',
  'poster-agenda': 'three to five numbered items',
  'poster-picture': 'picture across the top, title below',
  'social-quote': 'a quotation for a feed',
  'social-stat': 'one number and what it means',
  'social-announce': 'an announcement with an optional picture',
  'social-tips': 'two to four tips as blocks',
  'phone-welcome': 'first screen: welcome and one button',
  'phone-list': 'heading and two to five value rows',
  'phone-detail': 'one thing: picture, figure, text, button',
  'phone-settings': 'heading and three to six options',
  'phone-activity': 'home: greeting, figures, items, tabs',
  'phone-question': 'one question and its answer',
  'web-hero': 'landing headline with an optional picture',
  'web-features': 'three or four features in columns',
  'web-proof': 'row of big numbers and a quotation',
  'web-steps': 'three to five numbered steps in a row',
  'web-faq': 'two to four questions with answers',
  'web-cta': 'closing band with one button',
  'dashboard-overview': 'figures, a chart and a table',
  'dashboard-status': 'figures, alerts and a table',
  'price-list': 'single column of item and price rows',
  'price-menu': 'two priced sections side by side',
  'certificate-classic': 'framed certificate, two signatures',
  'certificate-award': 'award with an accent band and a rule',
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
  "Build a board: choose a layout and fill its named slots with words. Never write HTML.",
  "fill(layout, theme, size?, content): keys are slot names. Text: string. list: string[]. figure: {value,label}[]. chart: {kind:'bars'|'line'|'donut', labels, values}. table: {columns, rows}. picture: {asset, alt}.",
  "Leave out an optional slot and the layout closes up. Over-long text is refused with the count to cut.",
  "Use only the user's words and numbers. Never invent figures, names or claims.",
  ...toolLines(),
].join("\n");
