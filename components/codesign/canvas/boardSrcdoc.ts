/**
 * The document a board frame shows. Stand-in for the preview module that part A will provide: same shape (board and tokens
 * to a srcdoc string), so it can be swapped in one line. The frame is sandboxed with no same-origin and no scripts, and the
 * policy allows no network at all.
 */
import { writeHtml } from '@/lib/codesign/html';
import type { Board, Token } from '@/lib/codesign/types';

/** Token values become CSS custom properties; anything that could leave the declaration is dropped. */
function cssValue(value: string): string {
  return value.replace(/[<>{};\\]/g, '');
}

export function boardSrcdoc(board: Board, tokens: Token[]): string {
  const vars = tokens
    .filter((t) => /^[a-z][a-z0-9-]{0,60}$/.test(t.name))
    .map((t) => `--${t.name}:${cssValue(t.value)};`)
    .join('');
  const body = writeHtml(board.root);
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:\">",
    `<style>:root{${vars}}html,body{margin:0;height:100%}body{width:${board.w}px;min-height:${board.h}px;overflow:hidden;font-family:Inter,system-ui,sans-serif}</style>`,
    `</head><body>${body}</body></html>`,
  ].join('');
}
