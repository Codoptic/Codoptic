'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { AlignCenter, AlignLeft, AlignRight, Bold, List, ListOrdered, Palette } from 'lucide-react';
import { IconButton } from '@/components/ui/Button';
import type { DesignElement, DesignOp, Token } from '@/lib/codesign/types';
import { drawnValue, fieldValue, styleOps, tokensFor } from '@/lib/codesign/panels/properties';
import { ColourField, NumberField, TextField } from '@/components/codesign/panels/fields';
import { alignOf, alignSet, boldSet, isBold, listElement, listOn, type Align, type ListKind } from './textStyle';

type Box = Parameters<typeof drawnValue>[0];

interface Props {
  board: string;
  element: DesignElement;
  tokens: Token[];
  /** What the canvas draws for the element, shown quietly when it sets no value of its own. */
  box: Box;
  /** Where the bar sits: the element's screen box. It goes above the element, or below it when there is no room above. */
  anchor: { x: number; y: number; w: number; h: number };
  /** On a phone the bar is docked in a row at the bottom of the canvas, not over the element. */
  dock?: boolean;
  /** The room the canvas has, so the bar goes below the words when it fits and above them when it does not. */
  room: { w: number; h: number };
  /** Reports where the bar sits on the canvas, so the selection bar can keep clear of it. */
  onPlaced?: (rect: { x: number; y: number; w: number; h: number }) => void;
  /** Makes the change as operations on the board, one History step each. */
  apply: (ops: DesignOp[], label: string, merge?: string) => void;
}

/**
 * The text bar: shown over a selected text element. Font, size, bold, colour, alignment, line height and lists. Each control
 * uses the same field and token picker as the Properties panel, and each change is one step in History.
 */
export function TextBar({ board, element, tokens, box, anchor, dock = false, room, onPlaced, apply }: Props) {
  const style = element.style;
  const onStyle = (set: Record<string, string>, label: string, merge?: string) => apply(styleOps(board, [element], set), label, merge);
  const align = alignOf(style);
  const bold = isBold(style);
  const drawn = (prop: string) => drawnValue(box, prop);
  // The bar sits just above the words, or just below them when there is no room above. Its own height is measured, so it never covers them.
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    const next = { w: r?.width ?? 0, h: r?.height ?? 0 };
    if (next.w !== size.w || next.h !== size.h) setSize(next);
  }, [size.w, size.h, element.id, dock]);
  const below = anchor.y + anchor.h + size.h + 6 <= room.h;
  const top = below ? anchor.y + anchor.h + 6 : Math.max(0, anchor.y - size.h - 6);
  const left = Math.min(Math.max(0, anchor.x), Math.max(0, room.w - size.w));
  useLayoutEffect(() => {
    if (!dock && onPlaced && size.h) onPlaced({ x: left, y: top, w: size.w, h: size.h });
  }, [dock, onPlaced, left, top, size.w, size.h]);
  const [colourOpen, setColourOpen] = useState(false);
  const list = (kind: ListKind, label: string, icon: typeof List) => (
    <IconButton
      key={kind}
      size="sm"
      icon={icon}
      label={label}
      pressed={listOn(element, kind)}
      onClick={() => apply([{ op: 'replace', board, id: element.id, element: listElement(element, kind) }], listOn(element, kind) ? 'Took the list off' : `Made a ${label.toLowerCase()}`)}
    />
  );
  const alignButton = (value: Align, label: string, icon: typeof AlignLeft) => (
    <IconButton key={value} size="sm" icon={icon} label={`Align ${label.toLowerCase()}`} pressed={align === value} onClick={() => onStyle(alignSet(value), `Aligned the text ${label.toLowerCase()}`)} />
  );
  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label="Text"
      data-text-bar
      onPointerDown={(e) => e.stopPropagation()}
      className={`absolute z-30 flex flex-wrap items-center gap-1 rounded-md border border-ink-800 bg-ink-900 p-1 shadow-lg ${dock ? 'inset-x-2 bottom-2 justify-center' : 'max-w-full'}`}
      style={dock ? undefined : { left, top }}
    >
      <div className="w-36 shrink-0 [&_label]:sr-only">
        <TextField id="text-bar-font" label="Font" value={fieldValue([element], 'font-family')} drawn={drawn('font-family')} placeholder="Font" tokens={tokensFor(tokens, 'font')} onChange={(css, merge) => onStyle({ 'font-family': css }, 'Changed the font', merge)} />
      </div>
      <div className="w-24 shrink-0 [&_label]:sr-only">
        <NumberField id="text-bar-size" label="Size" value={fieldValue([element], 'font-size')} drawn={drawn('font-size')} min={1} tokens={tokensFor(tokens, 'size')} onChange={(css, merge) => onStyle({ 'font-size': css }, 'Changed the font size', merge)} />
      </div>
      <IconButton size="sm" icon={Bold} label="Bold" pressed={bold} onClick={() => onStyle(boldSet(style), bold ? 'Made the text regular' : 'Made the text bold')} />
      <div className="relative shrink-0">
        <IconButton size="sm" icon={Palette} label="Text colour" pressed={colourOpen} onClick={() => setColourOpen((v) => !v)} />
        {colourOpen ? (
          <div role="dialog" aria-label="Text colour" onKeyDown={(e) => { if (e.key === 'Escape') setColourOpen(false); }} className="absolute left-0 top-10 z-40 w-64 rounded-md border border-ink-800 bg-ink-900 p-3 shadow-lg">
            <ColourField id="text-bar-colour" label="Colour" value={fieldValue([element], 'color')} drawn={drawn('color')} tokens={tokensFor(tokens, 'colour')} onChange={(css, merge) => onStyle({ color: css }, 'Changed the text colour', merge)} />
          </div>
        ) : null}
      </div>
      {alignButton('left', 'Left', AlignLeft)}
      {alignButton('center', 'Centre', AlignCenter)}
      {alignButton('right', 'Right', AlignRight)}
      <div className="w-24 shrink-0 [&_label]:sr-only">
        <TextField id="text-bar-line" label="Line height" value={fieldValue([element], 'line-height')} drawn={drawn('line-height')} placeholder="1.4" onChange={(css, merge) => onStyle({ 'line-height': css }, 'Changed the line height', merge)} />
      </div>
      {list('bullet', 'Bulleted list', List)}
      {list('numbered', 'Numbered list', ListOrdered)}
    </div>
  );
}
