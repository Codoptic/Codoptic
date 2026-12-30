/**
 * How a web page reflows on a phone. The reader drops media queries from a design, so the rules live here, in the writer:
 * the exported file and the presenter both use them. At 600 px and below a web page is one column, text is at least 16 px,
 * buttons and links are at least 44 px high, pictures fill the width and nothing runs sideways.
 */
export const PHONE_MAX_W = 600;

/** The phone rules for one scope: `section[data-web]` in an export, `body` in the presenter's frame. */
export function reflowCss(scope: string): string {
  const sizes = Array.from({ length: 15 - 8 + 1 }, (_, i) => 8 + i)
    .map((n) => `${scope} [style*="font-size:${n}px"]`)
    .join(',');
  return [
    `${scope} > :first-child{width:100%!important;max-width:100%!important}`,
    `@media (max-width: ${PHONE_MAX_W}px){`,
    `${scope}{width:100%!important;max-width:100%!important;overflow-x:hidden}`,
    `${scope} *{box-sizing:border-box;max-width:100%!important;overflow-wrap:break-word}`,
    `${scope} [style*="display:flex"]{flex-direction:column!important;align-items:stretch!important}`,
    `${scope} [style*="display:grid"]{grid-template-columns:minmax(0,1fr)!important}`,
    `${scope} img,${scope} svg{width:100%!important;height:auto!important}`,
    `${scope} a,${scope} button{min-height:44px!important;display:inline-flex!important;align-items:center!important}`,
    `${sizes}{font-size:16px!important}`,
    '}',
  ].join('');
}
