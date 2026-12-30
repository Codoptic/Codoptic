/**
 * What a Codesign element may contain. Shared by the HTML reader, the operations and the preview, so a value refused in one
 * place is refused everywhere. Pure: no Node imports, so the browser can use it too.
 */
import { ELEMENT_TAGS, type ElementTag } from './types';

export const TAG_SET: ReadonlySet<string> = new Set<string>(ELEMENT_TAGS);

/** Canonical casing for tags written in lower case, such as linearGradient. */
export const CANONICAL_TAG: ReadonlyMap<string, ElementTag> = new Map(ELEMENT_TAGS.map((tag) => [tag.toLowerCase(), tag]));

export const ATTR_SET: ReadonlySet<string> = new Set([
  'href', 'src', 'alt', 'type', 'placeholder', 'value', 'name', 'for', 'title', 'colspan', 'rowspan', 'scope',
  'd', 'viewBox', 'points', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height',
  'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'opacity', 'transform',
  'offset', 'stop-color', 'stop-opacity', 'gradientUnits', 'gradientTransform', 'clip-path', 'preserveAspectRatio',
  'checked', 'selected', 'disabled', 'readonly', 'rows', 'cols', 'role', 'aria-label', 'aria-hidden',
]);

/** CSS properties an element may set. Everything else is refused, so a design cannot load fonts, scripts or outside pictures. */
export const CSS_PROPS: ReadonlySet<string> = new Set([
  'display', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'align-self', 'align-content', 'gap', 'row-gap', 'column-gap',
  'flex', 'flex-grow', 'flex-shrink', 'flex-basis', 'order',
  'grid-template-columns', 'grid-template-rows', 'grid-column', 'grid-row', 'grid-column-start', 'grid-column-end', 'grid-row-start', 'grid-row-end', 'place-items', 'place-content',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'aspect-ratio', 'box-sizing',
  'position', 'top', 'right', 'bottom', 'left', 'inset', 'z-index', 'overflow', 'overflow-x', 'overflow-y',
  'color', 'background', 'background-color', 'background-size', 'background-position', 'background-repeat', 'background-image',
  'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-decoration',
  'text-transform', 'white-space', 'word-break', 'text-overflow', 'vertical-align',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-width', 'border-style', 'border-color',
  'border-radius', 'outline', 'outline-offset', 'box-shadow', 'opacity', 'object-fit', 'object-position',
  'transform', 'transform-origin', 'transition', 'filter', 'backdrop-filter', 'mix-blend-mode',
  'fill', 'stroke', 'stroke-width', 'visibility', 'cursor', 'list-style', 'pointer-events',
]);

/** A safe CSS property name in kebab-case (no custom properties, no vendor hacks). */
export const CSS_NAME_RE = /^[a-z][a-z-]{0,60}$/;
/** An attribute name the allow-list may hold. No event attributes ever match. */
export const ATTR_NAME_RE = /^[a-zA-Z][a-zA-Z0-9:_-]{0,40}$/;
/** An id an element, board, page or other item may have. Also what a `data-cid` may hold. */
export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Why a CSS value is refused, or null when it is fine. Tokens such as var(--colour-accent) pass. */
export function cssValueProblem(value: string): string | null {
  if (value.length > 500) return 'The value is longer than 500 characters.';
  if (/url\s*\(|image-set|image\s*\(|expression\s*\(|@import|javascript:/i.test(value)) return 'Outside addresses and code are not allowed in a style.';
  if (/[<>{}\\;]|\/\*|\*\//.test(value)) return 'The style value holds a character that is not allowed.';
  return null;
}

/** Why an attribute value is refused, or null. Pictures come only from the host (`asset:<id>`); links only point inside the design. */
export function attrProblem(name: string, value: string): string | null {
  if (!ATTR_SET.has(name)) return `The attribute "${name}" is not allowed.`;
  if (value.length > 2000) return 'The attribute value is longer than 2,000 characters.';
  if (name === 'href' && !/^#[^\s]{0,200}$/.test(value)) return 'Links may only point inside the design (a #name address).';
  if (name === 'src' && !/^asset:[A-Za-z0-9_-]{1,64}$/.test(value)) return 'Pictures must come from the design’s own assets.';
  return null;
}
