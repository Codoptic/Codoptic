/**
 * The board player for a shared copy. It takes one board of the copy, the copy's states and its stylesheet, and nothing else.
 * The board runs the same play rules as Play and the preview: it is the same script (BRIDGE_SOURCE in lib/codesign/bridge.ts),
 * so a link cannot drift from Play. The only addition is a small forwarder that tells the visitor page which key or swipe was
 * pressed while the board had focus. No Node imports: the visitor page carries this text and runs it in the browser.
 */
import { BRIDGE_SOURCE } from '@/lib/codesign/bridge';

/** Keys and swipes pressed inside a board reach the visitor page. Controls keep their own keys (a button's Enter is not a page key). */
export const FORWARD_SOURCE = [
  "(function(){",
  "'use strict';",
  "function isControl(t){return !!t&&(/^(BUTTON|INPUT|TEXTAREA|SELECT|A|LABEL|SUMMARY)$/.test(t.tagName)||!!t.isContentEditable);}",
  "document.addEventListener('keydown',function(e){if(isControl(e.target))return;parent.postMessage({type:'share-key',key:e.key},'*');});",
  "var start=null;",
  "document.addEventListener('touchstart',function(e){var t=e.changedTouches[0];start={x:t.clientX,y:t.clientY};},{passive:true});",
  "document.addEventListener('touchend',function(e){if(!start)return;var t=e.changedTouches[0];parent.postMessage({type:'share-swipe',dx:t.clientX-start.x,dy:t.clientY-start.y},'*');start=null;},{passive:true});",
  "})();",
].join('\n');

/** The frame's own policy: no network, no frames, and only the two scripts above by hash. */
export function frameCsp(scriptHashes: string[]): string {
  return [
    "default-src 'none'",
    'img-src blob: data:',
    'font-src blob: data:',
    'media-src blob: data:',
    "style-src 'unsafe-inline'",
    `script-src ${scriptHashes.map((h) => `'${h}'`).join(' ')}`,
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/**
 * The player as text, for the visitor page to run. It defines cdxBoardDocument(board, states, css), which returns the document a
 * board's frame is given (srcdoc). The frame's policy is passed in by the caller, who computes the hashes on the server.
 */
export function playerSource(csp: string): string {
  return [
    `var CDX_FRAME_CSP = ${JSON.stringify(csp)};`,
    `var CDX_BRIDGE = ${JSON.stringify(BRIDGE_SOURCE)};`,
    `var CDX_FORWARD = ${JSON.stringify(FORWARD_SOURCE)};`,
    'function cdxBoardDocument(board, states, css) {',
    '  var values = {};',
    '  (states || []).forEach(function (s) { values[s.id] = s.start; });',
    '  var play = { board: board.id, revision: 0, states: values, elements: board.play || {}, fonts: {} };',
    '  var json = JSON.stringify(play).replace(/</g, "\\\\u003c");',
    '  return "<!doctype html><html lang=\\"en\\"><head><meta charset=\\"utf-8\\">" +',
    '    "<meta http-equiv=\\"Content-Security-Policy\\" content=\\"" + CDX_FRAME_CSP + "\\">" +',
    '    "<meta name=\\"referrer\\" content=\\"no-referrer\\">" +',
    '    "<style>" + (css || "") + " html,body{margin:0;background:#fff} [hidden]{display:none !important} img:not([src]){background:#eef0f4}</style></head>" +',
    '    "<body><main data-board=\\"" + board.id + "\\">" + board.html + "</main>" +',
    '    "<script type=\\"application/json\\" id=\\"cdx-play\\">" + json + "<\\/script>" +',
    '    "<script>" + CDX_BRIDGE + "<\\/script><script>" + CDX_FORWARD + "<\\/script></body></html>";',
    '}',
  ].join('\n');
}
