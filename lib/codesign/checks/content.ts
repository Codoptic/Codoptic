/** Rules about what the words, pictures and links say: leftovers, empty places, values outside the tokens, dead links. */
import type { Finding } from '../types';
import { advice, fault, label, directTextOf, type Ctx } from './context';
import { parseColour, resolveColour, toHex } from './colour';

const LOREM = /lorem ipsum|click to add|your text here|\blorem\b|\b(?:photo|image|picture|logo|video) here\b|\binsert [a-z ]+ here\b/i;
/** A bracketed marker, a template tag or a made-up percentage. None of these may reach a board: a missing fact is left out or sampled. */
export const MARKER = /\[[^\]\n]{2,}\]|\{\{[^}]*\}\}|\bXX%/i;
/** The text of a change or a board that carries a marker, or null when it is clean. Used to refuse writes. */
export function markerIn(text: string): string | null {
  if (LOREM.test(text)) return text.match(LOREM)![0];
  const hit = MARKER.exec(text);
  return hit ? hit[0] : null;
}
const COLOUR_PROPS = ['color', 'background', 'background-color', 'border-color', 'fill', 'stroke'];
const NOT_A_VALUE = /^(transparent|none|inherit|initial|unset|currentcolor)$/i;

function visibleVisits(ctx: Ctx) {
  return ctx.boards.flatMap((board) => (ctx.visits.get(board.id) ?? []).map((visit) => ({ board, visit })));
}

/** Words that were never replaced are faults; a marker the brief left open is advice, so a person can fill it in. */
export function placeholder(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const { board, visit } of visibleVisits(ctx)) {
    const words = directTextOf(visit.el);
    if (!words) continue;
    const hit = markerIn(words);
    if (hit) out.push(fault(board, 'placeholder', `${label(visit.el)} still has "${hit}" in it. Leave that out, or use plain sample words and mark them as sample.`, visit.el.id));
  }
  return out;
}

/** Colours typed in rather than taken from a token. Advice only: a one-off colour can be right. */
export function strayValue(ctx: Ctx): Finding[] {
  const tokenColours = ctx.design.tokens.filter((t) => t.kind === 'colour').map((t) => parseColour(t.value)).filter((c): c is [number, number, number] => !!c);
  if (tokenColours.length === 0) return [];
  const tokenHexes = new Set(tokenColours.map((c) => toHex(c)));
  const out: Finding[] = [];
  for (const { board, visit } of visibleVisits(ctx)) {
    for (const prop of COLOUR_PROPS) {
      const value = visit.el.style[prop];
      if (!value || value.includes('var(') || NOT_A_VALUE.test(value.trim())) continue;
      const parsed = resolveColour(value, []);
      if (!parsed) continue;
      if (!tokenHexes.has(toHex(parsed))) {
        out.push(advice(board, 'stray-value', `${label(visit.el)} sets ${prop} to ${value}, which is not a colour token.`, visit.el.id));
        break;
      }
    }
  }
  return out;
}

/** A picture place nobody filled, and a text element with no words at all. */
export function empty(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const { board, visit } of visibleVisits(ctx)) {
    const el = visit.el;
    if (el.slot && !el.attrs?.src && el.children.length === 0) {
      out.push(fault(board, 'empty', `${label(el)} is an empty picture place (${el.slot}); add a picture.`, el.id));
    } else if (EMPTY_TEXT_TAGS.has(el.tag) && el.children.length === 0) {
      out.push(advice(board, 'empty', `${label(el)} is an empty ${el.tag}.`, el.id));
    }
  }
  return out;
}
const EMPTY_TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'button', 'figcaption', 'blockquote']);

/** Pictures must be in the design. Links to the internet cannot load in an offline preview or an offline export. */
export function image(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const { board, visit } of visibleVisits(ctx)) {
    const el = visit.el;
    if (el.tag !== 'img') continue;
    const src = el.attrs?.src;
    if (!src) {
      if (!el.slot) out.push(fault(board, 'image', `${label(el)} has no picture.`, el.id));
      continue;
    }
    if (/^https?:/i.test(src) || src.startsWith('//')) {
      out.push(fault(board, 'image', `${label(el)} links to a picture on the internet; save it into the design first.`, el.id));
    } else if (src.startsWith('asset:')) {
      const id = src.slice('asset:'.length);
      if (!ctx.design.assets[id]) out.push(fault(board, 'image', `${label(el)} uses picture ${id}, which is not in the design.`, el.id));
    } else if (!src.startsWith('data:')) {
      out.push(fault(board, 'image', `${label(el)} has a picture source the design cannot read.`, el.id));
    }
    if (el.attrs?.alt === undefined) out.push(advice(board, 'image', `${label(el)} has no description (alt text).`, el.id));
  }
  return out;
}

/** Presses that go somewhere: a board or element that must exist, and links that go nowhere. */
export function link(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  const boardIds = new Set(ctx.boards.map((b) => b.id));
  for (const { board, visit } of visibleVisits(ctx)) {
    const el = visit.el;
    for (const action of el.interactions ?? []) {
      if (action.do === 'go' && !boardIds.has(action.board)) {
        out.push(fault(board, 'link', `${label(el)} goes to board ${action.board}, which is not in the design.`, el.id));
      } else if ((action.do === 'toggle' || action.do === 'show' || action.do === 'hide') && !ctx.allIds.has(action.element)) {
        out.push(fault(board, 'link', `${label(el)} ${action.do}s element ${action.element}, which is not in the design.`, el.id));
      } else if (action.do === 'open' && (!action.href || action.href.trim() === '#')) {
        out.push(advice(board, 'link', `${label(el)} opens nothing yet.`, el.id));
      }
    }
    if (el.tag === 'a' && (el.attrs?.href ?? '').trim() === '#') {
      out.push(advice(board, 'link', `${label(el)} is a link that goes nowhere (href #).`, el.id));
    }
  }
  return out;
}
