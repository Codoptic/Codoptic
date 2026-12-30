/**
 * The one tool description the model sees. It lists layouts by family in short lines and says how to call the fill
 * function. Kept under 900 tokens (about 3,000 characters); a test enforces the budget and that every layout is listed.
 */
import { LAYOUTS } from './catalogue';
import type { Family } from './types';

const SHORT: Record<string, string> = {
  'slide-colour-edge': 'title across a colour edge',
  'slide-giant-word': 'one word or number, very large',
  'slide-picture-band': 'picture with words on a band',
  'slide-card-grid': 'uneven cards, one tall picture',
  'slide-dark-metric': 'dark, big number, trend',
  'slide-chart-hero': 'chart two thirds wide, one takeaway',
  'slide-steps-icons': 'three icon steps in a line',
  'slide-before-after': 'before and after, two colours',
  'slide-quote-initials': 'large quote, initials badge',
  'slide-agenda-rows': 'numbered agenda rows, full width',
  'slide-wall-facts': 'four to six big facts',
  'slide-closing-action': 'closing ask as one large action',
  'slide-cover-split': 'cover with a picture beside',
  'slide-cover-centre': 'centred cover, no picture',
  'slide-cover-bleed': 'cover on a full accent field',
  'slide-section': 'section divider, big index',
  'slide-table': 'a table of two to four rows',
  'slide-team': 'two to four people with roles',
  'report-summary': 'figures, a chart, commentary',
  'report-cover': 'cover with a colour field',
  'report-text': 'text in columns, pull quote',
  'report-chart': 'finding as title, chart, table',
  'report-table': 'a table of up to 16 rows',
  'report-closing': 'dated next steps and owners',
  'report-memo': 'memo: label column, sections',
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
  'price-list': 'price rows, four to thirty items',
  'price-menu': 'two priced sections side by side',
  'certificate-classic': 'framed certificate, upright or wide',
  'certificate-award': 'award band, wide',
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
  "Build a board: pick a layout and fill its slots with words. Never write HTML.",
  "fill(layout, theme, size?, content): keys are slot names. Text: string. list: string[]. figure: {value,label}[]. chart: {kind,labels,values}. table: {columns,rows}. picture: {asset,alt}.",
  "Optional slots may be left out. Over-long text is refused with the count to cut.",
  "Use only the user's words and numbers. Invent nothing.",
  ...toolLines(),
].join("\n");
