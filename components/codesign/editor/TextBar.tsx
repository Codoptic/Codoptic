'use client';

import { useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AlignCenter, AlignLeft, AlignRight, Bold, Italic, Link2, List, ListOrdered, Minus, MoreHorizontal, Plus, RotateCcw } from 'lucide-react';
import { Tooltip } from '@/components/ui';
import type { Rect } from '../canvas/resize';
import type { DesignElement, DesignOp, Token } from '@/lib/codesign/types';
import { adjustNumber, drawnValue, fieldValue, parseNumber, styleOps, tokenNameOf, tokenRef, tokensFor } from '@/lib/codesign/panels/properties';
import { ColourField, TextField } from '@/components/codesign/panels/fields';
import { alignOf, alignSet, boldSet, fontLabel, isBold, isItalic, italicSet, listElement, listOn, resetTextSet, type Align, type ListKind } from './textStyle';
import { linkOf, withLink } from './textLinks';
import { textBarSpot } from './textBarLayout';
import { TextBarLinkBox, type LinkTarget } from './TextBarLinkBox';

type Box = Parameters<typeof drawnValue>[0];
type Open = 'colour' | 'align' | 'more' | 'link' | null;

interface Props {
  board: string;
  element: DesignElement;
  tokens: Token[];
  /** What the canvas draws for the element, shown quietly when it sets no value of its own. */
  box: Box;
  /** Where the bar sits: the element's screen box. The bar is placed clear of the words and of other boards. */
  anchor: Rect;
  /** On a phone the bar is docked in a row at the bottom of the canvas, not over the element. */
  dock?: boolean;
  /** The room the canvas has. */
  room: { w: number; h: number };
  /** Other boards on the page, in canvas pixels: the bar keeps off them. */
  avoid?: Rect[];
  /** Boards the link box can point to. */
  linkTargets?: LinkTarget[];
  /** Reports where the bar sits on the canvas, so the selection bar can keep clear of it. */
  onPlaced?: (rect: Rect) => void;
  /** Tells the editor when a menu or the link box is open. */
  onMenuOpen?: (open: boolean) => void;
  /** Makes the change as operations on the board, one History step each. */
  apply: (ops: DesignOp[], label: string, merge?: string) => void;
}

const TOOL = 'inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded px-1 text-ink-300 hover:bg-ink-800 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent aria-pressed:bg-accent/15 aria-pressed:text-accent disabled:opacity-40';
const FIELD = 'h-7 min-w-0 rounded border border-transparent bg-transparent px-1.5 text-sm text-ink-100 hover:border-ink-700 focus:border-accent focus:outline-none';
const MENU_ITEM = 'flex min-h-8 w-full items-center gap-2 rounded px-2 text-left text-sm text-ink-100 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
const DIVIDER = 'mx-0.5 h-5 w-px shrink-0 bg-ink-800';
const ALIGN_ICON = { left: AlignLeft, center: AlignCenter, right: AlignRight } as const;
const ALIGN_LABEL: Record<Align, string> = { left: 'Align left', center: 'Align centre', right: 'Align right' };

/** The face a font value shows in: a token's own value, or the words themselves. */
function faceOf(value: string, tokens: Token[]): string | undefined {
  const name = tokenNameOf(value);
  if (name) return tokens.find((t) => t.name === name)?.value;
  return value || undefined;
}

/** Puts the focus back on the selected board in the canvas, so keys work where the person was working. */
function focusCanvas() {
  document.querySelector<HTMLElement>('[aria-label^="Board "][aria-pressed="true"]')?.focus();
}

/**
 * The text bar: shown over a selected text element. One row of tools: font, size, bold, italic, colour, alignment, and a More
 * menu for line height, lists, link and reset. Each control makes one change, one History step. Arrow keys move along the row,
 * and Escape closes a menu or, with none open, returns the focus to the canvas.
 */
export function TextBar({ board, element, tokens, box, anchor, dock = false, room, avoid = [], linkTargets = [], onPlaced, onMenuOpen, apply }: Props) {
  const style = element.style;
  const onStyle = (set: Record<string, string>, label: string, merge?: string) => apply(styleOps(board, [element], set), label, merge);
  const drawn = (prop: string) => drawnValue(box, prop);
  const align = alignOf(style);
  const bold = isBold(style);
  const italic = isItalic(style);
  const link = linkOf(element);
  const listOpen = (kind: ListKind) => listOn(element, kind);
  const [open, setOpen] = useState<Open>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [fontDraft, setFontDraft] = useState<string | null>(null);
  const [sizeDraft, setSizeDraft] = useState<string | null>(null);

  // The bar measures itself, then sits where it covers neither the words nor another board.
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    const next = { w: r?.width ?? 0, h: r?.height ?? 0 };
    if (next.w !== size.w || next.h !== size.h) setSize(next);
  }, [size.w, size.h, element.id, dock]);
  const spot = dock ? { left: 0, top: 0 } : textBarSpot(anchor, size, room, avoid);
  useLayoutEffect(() => {
    if (!dock && onPlaced && size.h) onPlaced({ x: spot.left, y: spot.top, w: size.w, h: size.h });
  }, [dock, onPlaced, spot.left, spot.top, size.w, size.h]);
  // A menu or the link box open: the element's own bar steps aside, so the two never sit on each other.
  useLayoutEffect(() => {
    onMenuOpen?.(open !== null);
    return () => onMenuOpen?.(false);
  }, [open, onMenuOpen]);

  const toggle = (which: Exclude<Open, null>, from: HTMLElement) => {
    opener.current = from;
    setOpen((v) => (v === which ? null : which));
  };
  const close = () => {
    setOpen(null);
    opener.current?.focus();
  };
  const popover = (which: Exclude<Open, null>, label: string, body: React.ReactNode) =>
    open === which ? (
      <div role={which === 'link' ? 'dialog' : 'menu'} aria-label={label} className={`absolute left-0 z-40 rounded-md border border-ink-800 bg-ink-900 p-2 shadow-lg ${dock ? 'bottom-full mb-1' : 'top-full mt-1'}`}>
        {body}
      </div>
    ) : null;

  const sizeNow = fieldValue([element], 'font-size');
  const sizeBase = sizeNow.state === 'same' ? sizeNow.value : drawn('font-size') ?? '16px';
  const stepSize = (delta: number, merge?: string) => onStyle({ 'font-size': adjustNumber(sizeBase, delta, { min: 1 }) }, 'Changed the font size', merge);
  const commitSize = (text: string) => {
    setSizeDraft(null);
    const token = tokenNameOf(text);
    if (token && tokens.some((t) => t.name === token)) return onStyle({ 'font-size': tokenRef(token) }, 'Changed the font size');
    const typed = parseNumber(text);
    if (typed) onStyle({ 'font-size': `${typed.n}${typed.unit || 'px'}` }, 'Changed the font size');
  };

  const fontValue = fieldValue([element], 'font-family');
  const fontNow = fontValue.state === 'same' ? fontValue.value : '';
  // An unset font shows the face the board draws, in normal ink: a grey placeholder read as an empty field.
  const fontWords = fontNow || drawn('font-family') || '';
  const fontShown = fontLabel(fontWords, tokens);
  const colourNow = fieldValue([element], 'color');
  const swatch = colourNow.state === 'same' ? colourNow.value : drawn('color') ?? 'currentColor';

  const listElementApply = (kind: ListKind) => {
    const on = listOpen(kind);
    apply([{ op: 'replace', board, id: element.id, element: listElement(element, kind) }], on ? 'Took the list off' : `Made a ${kind === 'bullet' ? 'bulleted' : 'numbered'} list`);
    setOpen(null);
  };
  const setLink = (href: string | null) => {
    apply([{ op: 'replace', board, id: element.id, element: withLink(element, href) }], href === null ? 'Removed the link' : link === null ? 'Added a link' : 'Changed the link');
    setOpen(null);
  };

  const onBarKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (open) close();
      else focusCanvas();
      return;
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT') return;
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-bar-item]'));
    const at = items.indexOf(target);
    if (at < 0) return;
    e.preventDefault();
    const next = items[(at + (e.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length]!;
    next.focus();
  };

  return (
    <div
      ref={ref}
      data-text-bar
      onPointerDown={(e) => e.stopPropagation()}
      className={dock ? 'absolute inset-x-2 bottom-2 z-30 min-w-0' : 'absolute z-30 max-w-full'}
      style={dock ? undefined : { left: spot.left, top: spot.top }}
    >
      <div
        role="toolbar"
        aria-label="Text"
        onKeyDown={onBarKey}
        className={`flex h-9 items-center gap-0.5 overflow-x-auto whitespace-nowrap rounded-md border border-ink-800 bg-ink-900 px-1 shadow-lg ${dock ? 'w-full' : ''}`}
      >
        <Tooltip text="Font">
          <input
            data-bar-item
            aria-label="Font"
            className={`${FIELD} w-32`}
            style={{ fontFamily: faceOf(fontDraft ?? fontWords, tokens), width: dock ? 80 : 128 }}
            value={fontDraft ?? fontShown}
            placeholder="Font"
            list="text-bar-fonts"
            onChange={(e) => setFontDraft(e.target.value)}
            onBlur={() => {
              if (fontDraft === null) return;
              const t = fontDraft.trim();
              const token = tokensFor(tokens, 'font').find((x) => x.name === t || fontLabel(tokenRef(x.name), tokens) === t);
              setFontDraft(null);
              if (token) onStyle({ 'font-family': tokenRef(token.name) }, 'Changed the font');
              else if (t !== fontShown) onStyle({ 'font-family': t }, 'Changed the font');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
        </Tooltip>
        <datalist id="text-bar-fonts">
          {tokensFor(tokens, 'font').map((t) => <option key={t.name} value={fontLabel(tokenRef(t.name), tokens)} />)}
        </datalist>
        <span className={DIVIDER} aria-hidden />
        <Tooltip text="Smaller">
          <button type="button" data-bar-item aria-label="Make the text smaller" className={TOOL} onClick={() => stepSize(-1)}><Minus size={14} strokeWidth={1.9} aria-hidden /></button>
        </Tooltip>
        <input
          data-bar-item
          aria-label="Size"
          inputMode="decimal"
          className={`${FIELD} w-12 shrink-0 text-center tabular-nums`}
          value={sizeDraft ?? (sizeNow.state === 'same' ? (tokenNameOf(sizeNow.value) ?? String(parseNumber(sizeNow.value)?.n ?? sizeNow.value)) : String(parseNumber(drawn('font-size') ?? '')?.n ?? ''))}
          placeholder="Size"
          onChange={(e) => setSizeDraft(e.target.value)}
          onBlur={() => {
            if (sizeDraft !== null) commitSize(sizeDraft);
            setSizeDraft(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (sizeDraft !== null) commitSize(sizeDraft);
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              stepSize(e.key === 'ArrowUp' ? 1 : -1, 'arrow:text-bar-size');
            }
          }}
        />
        <Tooltip text="Larger">
          <button type="button" data-bar-item aria-label="Make the text larger" className={TOOL} onClick={() => stepSize(1)}><Plus size={14} strokeWidth={1.9} aria-hidden /></button>
        </Tooltip>
        <span className={DIVIDER} aria-hidden />
        <Tooltip text="Bold">
          <button type="button" data-bar-item aria-label="Bold" aria-pressed={bold} className={TOOL} onClick={() => onStyle(boldSet(style), bold ? 'Made the text regular' : 'Made the text bold')}><Bold size={15} strokeWidth={1.9} aria-hidden /></button>
        </Tooltip>
        <Tooltip text="Italic">
          <button type="button" data-bar-item aria-label="Italic" aria-pressed={italic} className={TOOL} onClick={() => onStyle(italicSet(style), italic ? 'Made the text upright' : 'Made the text italic')}><Italic size={15} strokeWidth={1.9} aria-hidden /></button>
        </Tooltip>
        <Tooltip text="Text colour">
          <button type="button" data-bar-item aria-label="Text colour" aria-haspopup="dialog" aria-expanded={open === 'colour'} className={TOOL} onClick={(e) => toggle('colour', e.currentTarget)}>
            <span aria-hidden className="h-3.5 w-3.5 rounded-full border border-ink-400" style={{ background: swatch }} />
          </button>
        </Tooltip>
        <span className={DIVIDER} aria-hidden />
        <Tooltip text="Alignment">
          <button type="button" data-bar-item aria-label="Text alignment" aria-haspopup="menu" aria-expanded={open === 'align'} className={TOOL} onClick={(e) => toggle('align', e.currentTarget)}>
            {(() => { const Icon = ALIGN_ICON[align ?? 'left']; return <Icon size={15} strokeWidth={1.9} aria-hidden />; })()}
          </button>
        </Tooltip>
        <Tooltip text="More text options">
          <button type="button" data-bar-item aria-label="More text options" aria-haspopup="menu" aria-expanded={open === 'more' || open === 'link'} className={TOOL} onClick={(e) => toggle('more', e.currentTarget)}>
            <MoreHorizontal size={16} strokeWidth={1.9} aria-hidden />
          </button>
        </Tooltip>
      </div>
      {open === 'colour' ? (
        <div role="dialog" aria-label="Text colour" className={`absolute left-0 z-40 w-64 rounded-md border border-ink-800 bg-ink-900 p-3 shadow-lg ${dock ? 'bottom-full mb-1' : 'top-full mt-1'}`}>
          <ColourField id="text-bar-colour" label="Colour" value={colourNow} drawn={drawn('color')} tokens={tokensFor(tokens, 'colour')} onChange={(css, merge) => onStyle({ color: css }, 'Changed the text colour', merge)} />
        </div>
      ) : null}
      {popover('align', 'Text alignment', (['left', 'center', 'right'] as Align[]).map((value) => (
        <button key={value} type="button" role="menuitemradio" aria-checked={align === value} aria-label={ALIGN_LABEL[value]} className={MENU_ITEM} onClick={() => { onStyle(alignSet(value), `Aligned the text ${value === 'center' ? 'centre' : value}`); setOpen(null); }}>
          {(() => { const Icon = ALIGN_ICON[value]; return <Icon size={15} strokeWidth={1.9} aria-hidden />; })()}
          {ALIGN_LABEL[value].replace('Align ', '')}
        </button>
      )))}
      {popover('more', 'Text options', (
        <div className="grid w-56 gap-1">
          <div className="px-2 py-1">
            <TextField id="text-bar-line" label="Line height" value={fieldValue([element], 'line-height')} drawn={drawn('line-height')} placeholder="1.4" onChange={(css, merge) => onStyle({ 'line-height': css }, 'Changed the line height', merge)} />
          </div>
          <button type="button" role="menuitemcheckbox" aria-checked={listOpen('bullet')} aria-label="Bulleted list" className={MENU_ITEM} onClick={() => listElementApply('bullet')}><List size={15} strokeWidth={1.9} aria-hidden />Bulleted list</button>
          <button type="button" role="menuitemcheckbox" aria-checked={listOpen('numbered')} aria-label="Numbered list" className={MENU_ITEM} onClick={() => listElementApply('numbered')}><ListOrdered size={15} strokeWidth={1.9} aria-hidden />Numbered list</button>
          <button type="button" role="menuitem" aria-label="Link" className={MENU_ITEM} onClick={() => setOpen('link')}><Link2 size={15} strokeWidth={1.9} aria-hidden />{link === null ? 'Add a link' : 'Change the link'}</button>
          <button type="button" role="menuitem" aria-label="Reset text style" className={MENU_ITEM} onClick={() => { onStyle(resetTextSet(), 'Reset the text style'); setOpen(null); }}><RotateCcw size={15} strokeWidth={1.9} aria-hidden />Reset text style</button>
        </div>
      ))}
      {popover('link', 'Link settings', (
        <TextBarLinkBox key={link ?? 'none'} current={link} targets={linkTargets} onApply={setLink} onRemove={() => setLink(null)} />
      ))}
    </div>
  );
}
