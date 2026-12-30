import type { DesignElement } from '../types';

/**
 * How a web page reflows on a phone. The reader drops media queries from a design, so the rules live here, in the writer:
 * the exported file and the presenter both use them.
 *
 * At 900 px and below, each text element shrinks until its longest word fits the width, and text is at least 16 px.
 * At 600 px and below, a web page is one column with 20 px side edges, vertical padding at most 40 px and gaps at most
 * 24 px. Pictures fill the width, buttons and links are at least 44 px high, and nothing runs sideways. No word is split.
 */
export const PHONE_MAX_W = 600;
export const TABLET_MAX_W = 900;
/** Side space on a phone, in px. */
const EDGE_PX = 20;
/** The text floor, in px. */
const TEXT_MIN_PX = 16;
/** Upper bound for a Latin character's width, as a share of the font size. Monospace fonts are about 0.6. */
const LATIN_EM = 0.66;
/** Characters that may break between any two letters: Japanese, Chinese and Korean. */
const CJK_RE = /[\u3000-\u9fff\uff00-\uffef\uac00-\ud7af]/;
const ID_OK = /^[A-Za-z0-9_-]{1,64}$/;

/** The widest unbreakable run of text, in em. Each CJK character is a break point and counts one em. */
export function longestWordEm(text: string): number {
  let best = 0;
  let run = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) {
      best = Math.max(best, run);
      run = 0;
    } else if (CJK_RE.test(ch)) {
      best = Math.max(best, run, 1);
      run = 0;
    } else {
      run += LATIN_EM;
    }
  }
  return Math.max(best, run);
}

/** The font size at which the longest word fills the phone width, as a CSS length. */
function fitLength(text: string): string | undefined {
  const em = longestWordEm(text);
  if (em <= 0) return undefined;
  return `calc((100vw - ${2 * EDGE_PX}px) / ${(Math.ceil(em * 100) / 100).toFixed(2)})`;
}

/** Lengths in px from a CSS shorthand of one to four values; undefined if any value is not a plain px length. */
function pxValues(value: string): number[] | undefined {
  const parts = value.trim().split(/\s+/);
  if (parts.length < 1 || parts.length > 4) return undefined;
  const out: number[] = [];
  for (const p of parts) {
    const m = /^(\d+(?:\.\d+)?)px$/.exec(p);
    if (!m) return undefined;
    out.push(Number(m[1]));
  }
  return out;
}

/** Top, right, bottom, left from a padding shorthand. */
function sides(v: number[]): [number, number, number, number] {
  if (v.length === 1) return [v[0]!, v[0]!, v[0]!, v[0]!];
  if (v.length === 2) return [v[0]!, v[1]!, v[0]!, v[1]!];
  if (v.length === 3) return [v[0]!, v[1]!, v[2]!, v[1]!];
  return [v[0]!, v[1]!, v[2]!, v[3]!];
}

/** Per element: the tablet font fit, and the phone spacing caps. Scope is the selector that holds the element. */
function elementRules(root: DesignElement, scope: string): { tablet: string[]; phone: string[] } {
  const tablet: string[] = [];
  const phone: string[] = [];
  // `inherited` is the font size the element gets from its parent when it has none of its own.
  const visit = (el: DesignElement, inherited: string | undefined) => {
    const own = /^(\d+(?:\.\d+)?)px$/.exec((el.style['font-size'] ?? '').trim());
    const size = own ? own[1]! : inherited;
    if (ID_OK.test(el.id)) {
      const sel = `${scope} [data-cid="${el.id}"]`;
      const text = el.children.map((c) => ('text' in c ? c.text : '')).join(' ');
      const fit = fitLength(text);
      if (fit && size) tablet.push(`${sel}{font-size:max(${TEXT_MIN_PX}px,min(${size}px,${fit}))!important}`);
      const decl: string[] = [];
      const pad = el.style.padding ? pxValues(el.style.padding) : undefined;
      if (pad) {
        const [t, r, b, l] = sides(pad);
        decl.push(`padding:${Math.min(t, 40)}px ${Math.min(r, EDGE_PX)}px ${Math.min(b, 40)}px ${Math.min(l, EDGE_PX)}px!important`);
      }
      const single: Array<[string, number]> = [['padding-left', EDGE_PX], ['padding-right', EDGE_PX], ['padding-top', 40], ['padding-bottom', 40], ['margin-top', 24], ['margin-bottom', 24]];
      for (const [prop, cap] of single) {
        const v = el.style[prop] ? pxValues(el.style[prop]) : undefined;
        if (v && v.length === 1) decl.push(`${prop}:${Math.min(v[0]!, cap)}px!important`);
      }
      const gap = el.style.gap ? pxValues(el.style.gap) : undefined;
      if (gap) decl.push(`gap:${gap.map((g) => `${Math.min(g, 24)}px`).join(' ')}!important`);
      if (decl.length) phone.push(`${sel}{${decl.join(';')}}`);
    }
    for (const c of el.children) if ('tag' in c) visit(c, size);
  };
  visit(root, undefined);
  return { tablet, phone };
}

/** The phone rules for one scope: `section[data-web]` in an export, `body` in the presenter's frame. `root` adds the per-element fits. */
export function reflowCss(scope: string, root?: DesignElement): string {
  const sizes = Array.from({ length: 15 - 8 + 1 }, (_, i) => 8 + i)
    .map((n) => `${scope} [style*="font-size:${n}px"]`)
    .join(',');
  const per = root ? elementRules(root, scope) : { tablet: [], phone: [] };
  return [
    `${scope} > :first-child{width:100%!important;max-width:100%!important}`,
    `@media (max-width: ${TABLET_MAX_W}px){`,
    ...per.tablet,
    '}',
    `@media (max-width: ${PHONE_MAX_W}px){`,
    `${scope}{width:100%!important;max-width:100%!important;overflow-x:hidden}`,
    `${scope} *{box-sizing:border-box;max-width:100%!important;overflow-wrap:normal!important;word-break:normal!important}`,
    `${scope} [style*="display:flex"]{flex-direction:column!important;align-items:stretch!important}`,
    `${scope} [style*="flex-wrap:wrap"]{flex-direction:row!important;flex-wrap:wrap!important}`,
    `${scope} [style*="display:grid"]{grid-template-columns:minmax(0,1fr)!important}`,
    `${scope} img,${scope} svg{width:100%!important;height:auto!important}`,
    `${scope} svg{max-width:min(100%,260px)!important}`,
    `${scope} a,${scope} button{min-height:44px!important;display:inline-flex!important;align-items:center!important}`,
    `${sizes}{font-size:16px!important}`,
    ...per.phone,
    '}',
  ].join('');
}
