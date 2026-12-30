'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { LucideIcon } from 'lucide-react';
import { Code2, Download, Play, PanelRight, AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter, AlignStartHorizontal, AlignStartVertical, AlignVerticalDistributeCenter, ArrowLeft, ClipboardPaste, Copy, Lock, Maximize2, Minus, Plus, Redo2, StickyNote, Trash2, Undo2, Unlock } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Tooltip } from '@/components/ui';
import type { Board, DesignElement, DesignOp } from '@/lib/codesign/types';
import { useDesign, type Sync } from '../client/useDesign';
import { newRequestId } from '../client/planChange';
import { pageBounds } from '../canvas/visible';
import { fitRect, MAX_ZOOM, MIN_ZOOM, zoomAt, zoomTo, type View } from '../canvas/viewport';
import { Canvas, type Boxes, type ElementSelection } from './Canvas';
import { ExportMenu } from '../export/ExportMenu';
import { PhoneMoreMenu } from './PhoneMoreMenu';
import { HandToCode } from '../export/HandToCode';
import { OFFER_KEY } from '../home/homeClient';
import { SidePanel } from './SidePanel';
import { PANELS } from './panels/registry';
import type { HeaderItem } from './headerItems';
import type { BoxReport } from '@/lib/codesign/preview';
import { findElement, moveStyle, parentOf } from './elements';
import { levelUp } from '../canvas/selection';
import { actionFor, editActionFor, nudgeFor, selectAllFor } from './shortcuts';
import { alignOps, distributeOps, duplicateBoard, nudgeOps, type AlignMode } from '../canvas/arrange';

const SYNC_TEXT: Record<Sync, string> = {
  loading: 'Opening…',
  ready: 'Saved on this Mac',
  saving: 'Saving…',
  offline: 'Offline. Changes wait here and are sent when the connection returns.',
  missing: 'This design is gone.',
};

const BUTTON = 'inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm text-ink-300 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-40 max-md:h-11 max-md:min-w-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
/** On a phone the header keeps one line: these run from the canvas, the menu or the keyboard, and stay on wider screens. */
const PHONE_HIDDEN = new Set(['note', 'zoom-out', 'zoom', 'zoom-in', 'actual', 'export', 'to-code', 'fit', 'present']);
/** On a phone these move to the toolbar under the top bar, with the pages. */
const PHONE_TOOLBAR = new Set(['fit', 'present']);

export function CodesignEditor({ id }: { id: string }) {
  const router = useRouter();
  const { design, sync, notice, clearNotice, act, undo, redo, hold } = useDesign(id);
  const [pageId, setPageId] = useState<string | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 });
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [measured, setMeasured] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const [handing, setHanding] = useState(false);
  const designId = design?.id;
  const [panHeld, setPanHeld] = useState(false);
  const [fitted, setFitted] = useState(false);
  const [elSel, setElSel] = useState<ElementSelection | null>(null);
  const [panel, setPanel] = useState<string | null>(null);
  // Properties, Layers and Comments are a sheet over the canvas on a phone, so the selected thing stays in view.
  const sheetOpen = panel !== null && Boolean(PANELS.find((p) => p.id === panel)?.sheet);
  const holdOther = useCallback((busy: boolean) => hold(busy), [hold]);
  const [draftText, setDraftText] = useState<{ text: string; nonce: number } | undefined>(undefined);
  // The words typed in the Design home's box go into the chat, unsent, once this design opens.
  useEffect(() => {
    if (!designId) return;
    const key = OFFER_KEY(designId);
    let text: string | null = null;
    try {
      text = sessionStorage.getItem(key);
      sessionStorage.removeItem(key);
    } catch {
      text = null;
    }
    if (text) {
      setDraftText({ text, nonce: Date.now() });
      setPanel('chat');
    }
  }, [designId]);
  const [boxes, setBoxes] = useState<Boxes>({});
  const [editing, setEditing] = useState<{ board: string; id: string } | null>(null);
  useEffect(() => {
    hold(editing !== null);
  }, [editing, hold]);
  const onBoxes = useCallback((board: string, b: Record<string, BoxReport>) => setBoxes((prev) => ({ ...prev, [board]: b })), []);

  const page = pageId ?? design?.pages[0]?.id ?? null;
  const clipboard = useRef<Board[]>([]);
  const pasteCount = useRef(0);
  const chosen: Board[] = design ? design.boards.filter((b) => selected.includes(b.id)) : [];

  const copyBoards = (boards: Board[], label: string, offset: number) => {
    const ids: string[] = [];
    const ops: DesignOp[] = boards.map((b) => {
      const id = newRequestId().slice(0, 12);
      ids.push(id);
      return { op: 'board.add', board: duplicateBoard(b, id, () => newRequestId().slice(0, 12), { dx: offset, dy: offset }) };
    });
    if (ops.length) act(ops, label);
    setSelected(ids);
  };

  const elementsChosen = elSel && design ? (design.boards.find((b) => b.id === elSel.board)?.root ? elSel : null) : null;

  const nudgeElements = (dx: number, dy: number) => {
    if (!elementsChosen || !design) return;
    const board = design.boards.find((b) => b.id === elementsChosen.board);
    if (!board) return;
    const ops: DesignOp[] = [];
    for (const id of elementsChosen.ids) {
      const el = findElement(board.root, id);
      if (el && !el.locked) ops.push({ op: 'style', board: board.id, id, set: moveStyle(el.style, dx, dy) });
    }
    if (ops.length) act(ops, 'Nudged an element');
  };

  const deleteSelected = () => {
    if (elementsChosen && design) {
      const board = design.boards.find((b) => b.id === elementsChosen.board);
      const ops: DesignOp[] = board ? elementsChosen.ids.filter((id) => board.root.id !== id && parentOf(board.root, id)).map((id) => ({ op: 'remove' as const, board: board.id, id })) : [];
      if (ops.length) act(ops, ops.length === 1 ? 'Deleted an element' : `Deleted ${ops.length} elements`);
      setElSel(null);
      return;
    }
    if (!chosen.length) return;
    act(chosen.map((b) => ({ op: 'board.remove' as const, board: b.id })), chosen.length === 1 ? 'Deleted a board' : `Deleted ${chosen.length} boards`);
    setSelected([]);
  };

  const duplicateSelected = () => copyBoards(chosen, 'Duplicated', 40);

  const copySelected = () => {
    clipboard.current = chosen;
  };

  const pasteBoards = () => {
    if (!clipboard.current.length) return;
    pasteCount.current += 1;
    copyBoards(clipboard.current, 'Pasted', 40 * pasteCount.current);
  };

  const alignSelected = (mode: AlignMode) => act(alignOps(chosen, mode), `Aligned ${chosen.length} boards`);
  const distributeSelected = (axis: 'x' | 'y') => act(distributeOps(chosen, axis), `Spaced ${chosen.length} boards`);
  const nudgeSelected = (dx: number, dy: number) => act(chosen.flatMap((b) => nudgeOps(b, dx, dy)), 'Nudged');
  const toggleLock = () => {
    const lock = chosen.some((b) => !b.locked);
    act(chosen.map((b) => ({ op: 'board.set' as const, board: b.id, set: { locked: lock } })), lock ? 'Locked' : 'Unlocked');
  };

  // Stable, and only changes the size when it really changed, so the canvas does not measure in a loop.
  const onSize = useCallback((s: { w: number; h: number }) => {
    setSize((cur) => (cur.w === s.w && cur.h === s.h ? cur : s));
    setMeasured(true);
  }, []);

  const fit = useCallback(() => {
    if (!design || !page) return;
    const bounds = pageBounds(design.boards.filter((b) => b.page === page));
    if (!bounds) return;
    if (size.w >= 720) {
      setView(fitRect(bounds, size, Math.round(Math.min(80, Math.min(size.w, size.h) * 0.08))));
      return;
    }
    // A phone fits the width of the board and starts at its top, so the board is as large as the screen allows.
    const pad = 16;
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (size.w - pad * 2) / Math.max(1, bounds.w)));
    setView({ zoom, x: bounds.x + bounds.w / 2 - size.w / 2 / zoom, y: bounds.y - 40 / zoom });
  }, [design, page, size]);

  // Fit once, after the canvas has measured itself, so the person sees the boards at a size that fits.
  useEffect(() => {
    if (design && measured && !fitted) {
      setFitted(true);
      fit();
    }
  }, [design, measured, fitted, fit]);

  const addNote = () => {
    if (!design || !page) return;
    const at = { x: Math.round(-view.x + size.w / view.zoom / 2 - 90), y: Math.round(-view.y + size.h / view.zoom / 2 - 60) };
    act([{ op: 'note.put', note: { id: newRequestId().slice(0, 12), page, kind: 'sticky', x: at.x, y: at.y, w: 180, h: 120, text: 'Note', colour: 'yellow' } }], 'Added a note');
  };

  const addPage = () => {
    if (!design) return;
    const name = `Page ${design.pages.length + 1}`;
    const pageIdNew = newRequestId().slice(0, 12);
    act([{ op: 'page.put', page: { id: pageIdNew, name } }], `Added ${name}`);
    setPageId(pageIdNew);
  };

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField = Boolean(target?.closest('input, textarea, select, [contenteditable="true"]'));
      const keyInput = { key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, inField };
      const edit = editActionFor(keyInput);
      const nudge = nudgeFor(keyInput);
      if (selectAllFor(keyInput) && !panHeld && design && page) {
        // Everything on the board in focus; with no board chosen, every board on the page.
        e.preventDefault();
        const board = elSel ? design.boards.find((b) => b.id === elSel.board) : chosen.length === 1 ? chosen[0] : undefined;
        if (board) {
          const ids = board.root.children.filter((c): c is DesignElement => 'tag' in c).map((c) => c.id);
          setSelected([]);
          setElSel(ids.length ? { board: board.id, ids } : null);
        } else {
          setElSel(null);
          setSelected(design.boards.filter((b) => b.page === page).map((b) => b.id));
        }
        return;
      }
      if (edit && !panHeld) {
        e.preventDefault();
        if (edit === 'delete') deleteSelected();
        else if (edit === 'duplicate') duplicateSelected();
        else if (edit === 'copy') copySelected();
        else pasteBoards();
        return;
      }
      if (nudge && (chosen.length || elementsChosen)) {
        e.preventDefault();
        if (elementsChosen) nudgeElements(nudge.dx, nudge.dy);
        else nudgeSelected(nudge.dx, nudge.dy);
        return;
      }
      if (e.key === 'Escape' && !inField) {
        if (elSel && design) {
          const board = design.boards.find((b) => b.id === elSel.board);
          const first = elSel.ids[0];
          const up = board && first ? levelUp(board.root, first) : null;
          if (up && board && up !== board.root.id) setElSel({ board: board.id, ids: [up] });
          else {
            setElSel(null);
            if (board) setSelected([board.id]);
          }
        } else setSelected([]);
        return;
      }
      const action = actionFor(keyInput);
      if (!action) return;
      if (action === 'undo' || action === 'redo') {
        e.preventDefault();
        if (action === 'undo') undo();
        else redo();
      } else if (action === 'fit') {
        e.preventDefault();
        fit();
      } else if (action === 'actual') {
        e.preventDefault();
        setView((v) => zoomTo(v, size, 1));
      } else if (action === 'zoom-in') {
        setView((v) => zoomAt(v, { x: size.w / 2, y: size.h / 2 }, 1.25));
      } else if (action === 'zoom-out') {
        setView((v) => zoomAt(v, { x: size.w / 2, y: size.h / 2 }, 0.8));
      } else if (action === 'pan-hold') {
        if (!inField) {
          e.preventDefault();
          setPanHeld(true);
        }
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ') setPanHeld(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [fit, redo, size, undo, chosen, panHeld, elSel, design, page]);

  if (sync === 'missing') {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-base text-ink-100">{SYNC_TEXT.missing}</p>
        <Link href="/codesign" className="text-sm text-accent hover:underline">Back to Design</Link>
      </div>
    );
  }
  if (!design || !page) {
    return <div className="flex flex-1 items-center justify-center text-sm text-ink-400" role="status">{SYNC_TEXT.loading}</div>;
  }

  const zoomPercent = Math.round(view.zoom * 100);
  const headerItems: HeaderItem[] = [
    { id: 'undo', label: 'Take back', shortcut: '⌘Z', icon: Undo2, run: undo },
    { id: 'redo', label: 'Put back', shortcut: '⇧⌘Z', icon: Redo2, run: redo },
    { id: 'note', label: 'Add a sticky note', icon: StickyNote, text: 'Note', run: addNote },
    { id: 'panel', label: panel ? 'Hide the panel' : 'Show the panel', icon: PanelRight, pressed: panel !== null, run: () => setPanel((p) => (p ? null : 'chat')) },
    { id: 'zoom-out', label: 'Zoom out', shortcut: '-', icon: Minus, disabled: view.zoom <= MIN_ZOOM, run: () => setView((v) => zoomAt(v, { x: size.w / 2, y: size.h / 2 }, 0.8)) },
    { id: 'zoom', label: 'Zoom', text: `${zoomPercent}%`, readout: true },
    { id: 'zoom-in', label: 'Zoom in', shortcut: '+', icon: Plus, disabled: view.zoom >= MAX_ZOOM, run: () => setView((v) => zoomAt(v, { x: size.w / 2, y: size.h / 2 }, 1.25)) },
    { id: 'fit', label: 'Fit the page', shortcut: '⇧1', icon: Maximize2, text: 'Fit', run: fit },
    { id: 'actual', label: '100 per cent', shortcut: '⇧0', text: '100%', run: () => setView((v) => zoomTo(v, size, 1)) },
    { id: 'export', label: 'Export', icon: Download, text: 'Export', run: () => setExporting(true) },
    { id: 'to-code', label: 'Hand to Code', icon: Code2, text: 'Hand to Code', run: () => setHanding(true) },
    { id: 'present', label: 'Present', icon: Play, text: 'Present', run: () => router.push(`/codesign/${design?.id ?? id}/present`) },
  ];
  return (
    <section aria-label={design.title} className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-nowrap items-center gap-2 border-b border-ink-800 px-3 py-2">
        <Tooltip text="All designs">
          <Link href="/codesign" aria-label="All designs" className={BUTTON}><ArrowLeft size={16} strokeWidth={1.8} aria-hidden /></Link>
        </Tooltip>
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-100 md:flex-none">{design.title}</h1>
        <nav aria-label="Pages" className="hidden shrink-0 items-center gap-1 md:flex">
          {design.pages.map((p) => (
            <button key={p.id} type="button" aria-pressed={p.id === page} onClick={() => { setPageId(p.id); setFitted(false); }} className={`${BUTTON} ${p.id === page ? 'bg-ink-800 text-ink-100' : ''}`}>
              {p.name}
            </button>
          ))}
          <Tooltip text="Add a page">
            <button type="button" onClick={addPage} className={BUTTON} aria-label="Add a page">+</button>
          </Tooltip>
        </nav>
        <div className="ml-auto flex shrink-0 flex-nowrap items-center justify-end gap-1">
          <PhoneMoreMenu designId={design.id} title={design.title} onExport={() => setExporting(true)} onHandToCode={() => setHanding(true)} />
          {headerItems.map((item) =>
            item.readout ? (
              <span key={item.id} className={`w-12 text-center text-xs tabular-nums text-ink-300 ${PHONE_HIDDEN.has(item.id) ? 'hidden md:inline' : ''}`} aria-live="polite">{item.text}</span>
            ) : (
              <span key={item.id} className={PHONE_HIDDEN.has(item.id) ? 'hidden md:inline-flex' : 'inline-flex'}>
                <Tooltip text={item.label} shortcut={item.shortcut}>
                  <button type="button" onClick={item.run} disabled={item.disabled} aria-label={item.label} aria-pressed={item.pressed} className={BUTTON}>
                    {item.icon ? <item.icon size={16} strokeWidth={1.8} aria-hidden /> : null}
                    {item.text ? <span className={item.icon ? 'hidden md:inline' : undefined}>{item.text}</span> : null}
                  </button>
                </Tooltip>
              </span>
            ),
          )}
        </div>
      </header>
      <div role="toolbar" aria-label="Pages and view" className="flex items-center gap-1 border-b border-ink-800 px-3 py-1 md:hidden">
        <nav aria-label="Pages" className="flex min-w-0 shrink items-center gap-1 overflow-hidden">
          {design.pages.map((p) => (
            <button key={p.id} type="button" aria-pressed={p.id === page} onClick={() => { setPageId(p.id); setFitted(false); }} className={`${BUTTON} ${p.id === page ? 'bg-ink-800 text-ink-100' : ''}`}>
              {p.name}
            </button>
          ))}
          <button type="button" onClick={addPage} className={BUTTON} aria-label="Add a page">+</button>
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {headerItems.filter((item) => PHONE_TOOLBAR.has(item.id)).map((item) => (
            <button key={item.id} type="button" onClick={item.run} disabled={item.disabled} aria-label={item.label} className={BUTTON}>
              {item.icon ? <item.icon size={16} strokeWidth={1.8} aria-hidden /> : null}
              {item.text ? <span className="sr-only">{item.text}</span> : null}
            </button>
          ))}
        </div>
      </div>
      {design ? <ExportMenu designId={design.id} boards={design.boards.map((b) => ({ id: b.id, name: b.name, w: b.w, h: b.h }))} open={exporting} onOpenChange={setExporting} /> : null}
      {design && handing ? <HandToCode designId={design.id} title={design.title} onClose={() => setHanding(false)} /> : null}
      {chosen.length > 0 ? (
        <div role="toolbar" aria-label="Selection" className="flex flex-wrap items-center gap-1 border-b border-ink-800 bg-ink-900 px-3 py-1">
          <span className="mr-2 text-xs text-ink-300">{chosen.length === 1 ? chosen[0]!.name : `${chosen.length} boards`}</span>
          {chosen.length > 1 ? (
            <>
              <IconButton label="Align left edges" icon={AlignStartVertical} onClick={() => alignSelected('left')} />
              <IconButton label="Align centres across" icon={AlignCenterVertical} onClick={() => alignSelected('centre-x')} />
              <IconButton label="Align right edges" icon={AlignEndVertical} onClick={() => alignSelected('right')} />
              <IconButton label="Align tops" icon={AlignStartHorizontal} onClick={() => alignSelected('top')} />
              <IconButton label="Align middles" icon={AlignCenterHorizontal} onClick={() => alignSelected('centre-y')} />
              <IconButton label="Align bottoms" icon={AlignEndHorizontal} onClick={() => alignSelected('bottom')} />
              <IconButton label="Space evenly across" icon={AlignHorizontalDistributeCenter} onClick={() => distributeSelected('x')} />
              <IconButton label="Space evenly down" icon={AlignVerticalDistributeCenter} onClick={() => distributeSelected('y')} />
            </>
          ) : null}
          <IconButton label="Duplicate" shortcut="⌘D" icon={Copy} onClick={duplicateSelected} />
          <IconButton label="Copy" shortcut="⌘C" icon={Copy} onClick={copySelected} />
          <IconButton label="Paste" shortcut="⌘V" icon={ClipboardPaste} onClick={pasteBoards} />
          <IconButton label={chosen.some((b) => !b.locked) ? 'Lock' : 'Unlock'} icon={chosen.some((b) => !b.locked) ? Lock : Unlock} onClick={toggleLock} />
          <IconButton label="Delete" shortcut="Delete" icon={Trash2} onClick={deleteSelected} />
        </div>
      ) : null}
      {notice ? (
        <div role="alert" className="flex items-center justify-between gap-3 border-b border-ink-800 bg-ink-900 px-3 py-2 text-sm text-ink-100">
          <span>{notice}</span>
          <button type="button" onClick={clearNotice} className="text-ink-400 hover:text-ink-100">Dismiss</button>
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1">
        <div className={panel && !sheetOpen ? 'hidden min-h-0 flex-1 md:flex' : 'flex min-h-0 flex-1'}>
        <Canvas
          design={design}
          pageId={page}
          view={view}
          onView={setView}
          boardSel={selected}
          onBoardSel={(ids, shift) => setSelected((cur) => (shift ? [...cur.filter((i) => !ids.includes(i)), ...ids.filter((i) => !cur.includes(i))] : ids))}
          elSel={elSel}
          onElSel={setElSel}
          boxes={boxes}
          onBoxes={onBoxes}
          onAct={(ops: DesignOp[], label) => act(ops, label)}
          panHeld={panHeld}
          onSize={onSize}
          editing={editing}
          onEditing={setEditing}
          onBusy={holdOther}
        />
        </div>
        {panel ? (
          <div className={sheetOpen ? 'absolute inset-x-0 bottom-0 z-20 flex h-[60%] md:static md:z-auto md:h-auto' : 'absolute inset-x-0 top-0 bottom-0 z-20 flex md:static md:z-auto'}>
            <SidePanel
              design={design}
              tab={panel}
              onTab={setPanel}
              board={selected[0] ?? null}
              selected={elSel?.ids ?? []}
              measured={boxes}
              select={(board, element) => {
                setSelected([board]);
                setElSel(element ? { board, ids: [element] } : null);
              }}
              selectElements={(board, ids) => {
                setSelected([board]);
                setElSel(ids.length ? { board, ids } : null);
              }}
              apply={(ops, label, merge) => act(ops, label, merge)}
              draftText={draftText}
              draft={(text) => setDraftText({ text, nonce: Date.now() })}
              onClose={() => setPanel(null)}
            />
          </div>
        ) : null}
      </div>
      <footer className="flex items-center justify-between border-t border-ink-800 px-3 py-1 text-xs text-ink-400">
        <span role="status">{SYNC_TEXT[sync]}</span>
        <span>{(() => { const n = design.boards.filter((b) => b.page === page).length; return `${n} ${n === 1 ? 'board' : 'boards'}`; })()}</span>
      </footer>
    </section>
  );
}

function IconButton({ label, shortcut, icon: Icon, onClick }: { label: string; shortcut?: string; icon: LucideIcon; onClick: () => void }) {
  return (
    <Tooltip text={label} shortcut={shortcut}>
      <button type="button" onClick={onClick} aria-label={label} className={BUTTON}>
        <Icon size={16} strokeWidth={1.8} aria-hidden />
      </button>
    </Tooltip>
  );
}
