/**
 * What a Codesign element may contain. Shared by the HTML reader, the operations and the preview, so a value refused in one
 * place is refused everywhere. Pure: no Node imports, so the browser can use it too.
 */
import { ELEMENT_TAGS, type ElementTag } from './types';

export const TAG_SET: ReadonlySet<string> = new Set<string>(ELEMENT_TAGS);

/** Canonical casing for tags written in lower case, such as linearGradient. */
export const CANONICAL_TAG: ReadonlyMap<string, ElementTag> = new Map(ELEMENT_TAGS.map((tag) => [tag.toLowerCase(), tag]));

export const ATTR_SET: ReadonlySet<string> = new Set([
  'href', 'src', 'alt', 'type', 'placeholder', 'value', 'name', 'for', 'title', 'colspan', 'rowspan', 'scope', 'data-sample', 'data-chart',
  'd', 'viewBox', 'points', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height',
  'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'opacity', 'transform',
  'offset', 'stop-color', 'stop-opacity', 'gradientUnits', 'gradientTransform', 'clip-path', 'preserveAspectRatio',
  'checked', 'selected', 'disabled', 'readonly', 'rows', 'cols', 'role', 'aria-label', 'aria-hidden',
]);

const CSS_LIST = [
  'display', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'align-self', 'align-content', 'gap', 'row-gap', 'column-gap',
  'flex', 'flex-grow', 'flex-shrink', 'flex-basis', 'order',
  'grid-template-columns', 'grid-template-rows', 'grid-template-areas', 'grid-area', 'grid-auto-flow', 'grid-auto-rows', 'grid-auto-columns',
  'grid-column', 'grid-row', 'grid-column-start', 'grid-column-end', 'grid-row-start', 'grid-row-end',
  'place-items', 'place-content', 'place-self', 'justify-items', 'justify-self',
  'columns', 'column-count',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'padding-inline', 'padding-block',
  'padding-inline-start', 'padding-inline-end', 'padding-block-start', 'padding-block-end',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'margin-inline', 'margin-block',
  'margin-inline-start', 'margin-inline-end', 'margin-block-start', 'margin-block-end',
  'inset-inline', 'inset-block',
  'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'aspect-ratio', 'box-sizing',
  'position', 'top', 'right', 'bottom', 'left', 'inset', 'z-index', 'overflow', 'overflow-x', 'overflow-y', 'overflow-wrap',
  'isolation', 'writing-mode', 'direction',
  'color', 'accent-color', 'background', 'background-color', 'background-size', 'background-position', 'background-repeat', 'background-image',
  'background-clip', '-webkit-background-clip', '-webkit-text-fill-color',
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'font-variant-numeric', 'font-feature-settings',
  'line-height', 'letter-spacing', 'text-align', 'text-decoration', 'text-decoration-color', 'text-decoration-thickness',
  'text-underline-offset', 'text-transform', 'text-indent', 'text-shadow', 'text-wrap', 'hyphens',
  'white-space', 'word-break', 'text-overflow', 'vertical-align',
  '-webkit-line-clamp', '-webkit-box-orient',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-width', 'border-style', 'border-color',
  'border-radius', 'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
  'border-collapse', 'border-spacing', 'table-layout',
  'outline', 'outline-offset', 'box-shadow', 'opacity', 'object-fit', 'object-position',
  'transform', 'transform-origin', 'rotate', 'scale', 'transition', 'filter', 'backdrop-filter', 'mix-blend-mode',
  'clip-path', 'mask-image', '-webkit-mask-image',
  'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-dasharray', 'visibility', 'cursor', 'list-style', 'pointer-events',

  // Per-side borders, word spacing and list markers: what a model page's own rules resolve to on a board (import/resolve.ts).
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'word-spacing', 'text-decoration-line', 'list-style-type',
];

/** CSS properties an element may set. Everything else is refused, so a design cannot load fonts, scripts or outside pictures. */
export const CSS_PROPS: ReadonlySet<string> = new Set(CSS_LIST);

/**
 * Properties whose value must start with a particular form, as a regular expression source. A value that does not match is
 * refused with a reason. Kept as text so the browser bridge can use the same rules.
 */
export const CSS_VALUE_RULES: Readonly<Record<string, string>> = {
  'clip-path': '^(inset|circle|ellipse|polygon)\\(',
  'mask-image': '^(none|(repeating-)?(linear|radial|conic)-gradient\\()',
  '-webkit-mask-image': '^(none|(repeating-)?(linear|radial|conic)-gradient\\()',
};

/** Picture, font and video types the host may send to a preview frame, and the largest size of one. */
export const ASSET_MIME_SET: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml', 'font/woff2', 'video/mp4']);
export const MAX_ASSET_BYTES = 50 * 1024 * 1024;

/** A safe CSS property name in kebab-case, optionally with the -webkit- prefix. No custom properties, no other vendor hacks. */
export const CSS_NAME_RE = /^(-webkit-)?[a-z][a-z-]{0,60}$/;
/** An attribute name the allow-list may hold. No event attributes ever match. */
export const ATTR_NAME_RE = /^[a-zA-Z][a-zA-Z0-9:_-]{0,40}$/;
/** An id an element, board, page or other item may have. Also what a `data-cid` may hold. */
export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A picture or font from the design's own assets, written as asset(<id>) in a style. */
const ASSET_CALL_RE = /asset\(([A-Za-z0-9_-]{1,64})\)/gi;

/**
 * Why a CSS value is refused, or null when it is fine. Tokens such as var(--colour-accent) pass. Pass the property name to
 * apply that property's own rule (clip-path must be a basic shape, mask-image a gradient).
 */
export function cssValueProblem(value: string, name?: string): string | null {
  if (value.length > 500) return 'The value is longer than 500 characters.';
  if (/url\s*\(|image-set|image\s*\(|expression\s*\(|@import|javascript:/i.test(value)) return 'Outside addresses and code are not allowed in a style.';
  if (/[<>{}\\;]|\/\*|\*\//.test(value)) return 'The style value holds a character that is not allowed.';
  if (/asset\s*\(/i.test(value.replace(ASSET_CALL_RE, ''))) return 'A picture must be named as asset(<id>) from the design’s own pictures.';
  const rule = name ? CSS_VALUE_RULES[name] : undefined;
  if (rule && !new RegExp(rule, 'i').test(value.trim())) {
    return name === 'clip-path' ? 'clip-path must be a basic shape such as inset(), circle(), ellipse() or polygon().' : `${name} must be a gradient or none.`;
  }
  return null;
}

/** The asset ids a style value names with asset(<id>). */
export function assetIdsIn(value: string): string[] {
  return [...value.matchAll(ASSET_CALL_RE)].map((m) => m[1]!);
}

/** Why an attribute value is refused, or null. Pictures come only from the host (`asset:<id>`); links only point inside the design. */
export function attrProblem(name: string, value: string): string | null {
  if (!ATTR_SET.has(name)) return `The attribute "${name}" is not allowed.`;
  if (value.length > 2000) return 'The attribute value is longer than 2,000 characters.';
  if (name === 'href' && !/^#[^\s]{0,200}$/.test(value)) return 'Links may only point inside the design (a #name address).';
  if (name === 'src' && !/^asset:[A-Za-z0-9_-]{1,64}$/.test(value)) return 'Pictures must come from the design’s own assets.';
  return null;
}
