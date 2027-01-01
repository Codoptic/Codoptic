'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { IconButton } from '@/components/ui/Button';
import { Code2, Download, Play, MessageSquare, AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter, AlignStartHorizontal, AlignStartVertical, AlignVerticalDistributeCenter, ArrowLeft, ChevronLeft, ChevronRight, CircleQuestionMark, ClipboardPaste, Copy, Frame, Layers, Lock, LayoutGrid, Maximize2, Minus, Plus, Redo2, StickyNote, Trash2, Undo2, Unlock, Share2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Tooltip } from '@/components/ui';
import type { Board, DesignElement, DesignOp } from '@/lib/codesign/types';
import { readClip, writeClip, type WriteResult } from '@/lib/codesign/boardClip';
import { copyFailure, pasteReport, picturesInTrees, picturesUsedBy, planPaste } from '@/lib/codesign/boardPaste';
import { useDesign, type Sync } from '../client/useDesign';
import { newRequestId } from '../client/planChange';
import { boardScreenRect, pageBounds } from '../canvas/visible';
import { fitRect, MAX_ZOOM, MIN_ZOOM, screenToWorld, zoomAt, zoomTo, type View } from '../canvas/viewport';
import { Canvas, type Boxes, type ElementSelection } from './Canvas';
import { ExportMenu } from '../export/ExportMenu';
import { VersionsPanel } from '../variants/VersionsPanel';
import { PhoneMoreMenu } from './PhoneMoreMenu';
import { headerSlotClass, headerTextClass } from './headerWidth';
import { nextPageName } from './pageName';
import { HandToCode } from '../export/HandToCode';
import { ShareDialog } from '../share/ShareButton';
import { OFFER_KEY } from '../home/homeClient';
import { SidePanel } from './SidePanel';
import { readRememberedPanel, rememberPanel, startPanel } from './panelStart';
import { TextBar } from './TextBar';
import { isTextElement } from './textStyle';
import { SelectionBar } from './SelectionBar';
import { PANELS } from './panels/registry';
import type { HeaderItem } from './headerItems';
import type { BoxReport } from '@/lib/codesign/preview';
import { findElement, moveStyle, parentOf } from './elements';
import { levelUp } from '../canvas/selection';
import { actionFor, boardJumpFor, editActionFor, helpFor, insertFor, insertMenuFor, nudgeFor, selectAllFor, type InsertKind } from './shortcuts';
import { InsertMenu } from '../insert/InsertMenu';
import { takenBoxes, useInserts } from '../insert/useInserts';
import { IconPicker } from '../insert/IconPicker';
import { InsertEditor } from '../insert/InsertEditor';
import { chartSpecOf } from '../insert/chart';
import { tableGridOf } from '../insert/table';
import { insertMenuItems } from '../insert/insertItems';
import { HelpSheet } from './HelpSheet';
import { readingOrder } from '@/lib/codesign/order';
import { jumpTarget, KIND_NAME, newBoardFrom, nextBoardPlace, wrapRows } from '../canvas/boards';
import { boardView, LABEL_ROOM, openingView, sheetView } from '../canvas/openingView';
import { boardNameRect } from './boardNames';
import { loadView, saveView } from './savedView';
import { INSERT_LABEL, newElement } from './insertElement';
import { boardInView, clearSpot, insertSizeFor, placeAt, visibleSpot } from './insertScale';
import { wordsToKeep, type PendingText } from './pendingText';
import { alignOps, distributeOps, duplicateBoard, nudgeOps, type AlignMode } from '../canvas/arrange';
import { offsetPasted, alignElementOps, distributeElementOps, duplicateElementOps, groupOps, lockOps, orderOps, ungroupOps, type ArrangeItem } from '../canvas/elementArrange';
import type { Rect } from '../canvas/resize';
import { barSlots, unionRect, type BarSlot, type BarState } from './barLayout';

const SYNC_TEXT: Record<Sync, string> = {
  loading: 'Opening…',
  ready: 'Saved on this Mac',
  saving: 'Saving…',
  offline: 'Offline. Changes wait here and are sent when the connection returns.',
  missing: 'This design is gone.',
};

/** Below this width the canvas is a phone: one board at a time, moved between with the board strip. */
const PHONE_WIDTH = 640;

const BUTTON = 'inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm text-ink-300 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-40 max-md:h-11 max-md:min-w-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
/** On a phone the header keeps one line: these run from the canvas, the menu or the keyboard, and stay on wider screens. */
const PHONE_HIDDEN = new Set(['note', 'zoom-out', 'zoom', 'zoom-in', 'actual', 'export', 'to-code', 'share', 'fit', 'present', 'chat']);
/** On a phone these move to the toolbar under the top bar, with the pages. */
const PHONE_TOOLBAR = new Set(['chat', 'fit', 'present']);

export function CodesignEditor({ id }: { id: string }) {
  const router = useRouter();
  const { design, sync, notice, clearNotice, say, act: actDesign, undo: undoDesign, redo: redoDesign, hold, canUndo, canRedo } = useDesign(id);
  /** The last change or step, said in words for a screen reader and written in the footer's live line. */
  const [said, setSaid] = useState('');
  const act = (ops: DesignOp[], label: string, merge?: string) => {
    setSaid(label);
    actDesign(ops, label, merge);
  };
  const undo = () => {
    setSaid('Took back the last change');
    undoDesign();
  };
  const redo = () => {
    setSaid('Put back the change');
    redoDesign();
  };
  const [help, setHelp] = useState(false);
  const [pageId, setPageId] = useState<string | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 });
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [measured, setMeasured] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const [versioning, setVersioning] = useState(false);
  const [handing, setHanding] = useState(false);
  const [sharing, setSharing] = useState(false);
  const designId = design?.id;
  const [panHeld, setPanHeld] = useState(false);
  const [fitted, setFitted] = useState(false);
  const [elSel, setElSel] = useState<ElementSelection | null>(null);
  // Where the text bar sits, so the selection bar keeps clear of it.
  const [textBox, setTextBox] = useState<Rect | null>(null);
  const [textMenuOpen, setTextMenuOpen] = useState(false);
  // Chosen before the first measure, so the board fits the space the panel leaves.
  const [panel, setPanelState] = useState<string | null>(() => (typeof window === 'undefined' ? null : startPanel(window.innerWidth, readRememberedPanel())));
  const setPanel = (next: string | null) => {
    setPanelState(next);
    if (typeof window !== 'undefined') rememberPanel(next !== null, window.innerWidth);
  };
  // Properties, Layers and Comments are a sheet over the canvas on a phone, so the selected thing stays in view.
  const sheetOpen = panel !== null && Boolean(PANELS.find((p) => p.id === panel)?.sheet);
  // A drag or resize in progress: the bar hides until it ends, and other people's changes wait for it.
  const [busy, setBusy] = useState(false);
  const holdOther = useCallback((next: boolean) => {
    hold(next);
    setBusy(next);
  }, [hold]);
  const [draftText, setDraftText] = useState<{ text: string; nonce: number; send?: boolean } | undefined>(undefined);
  // The words typed in the Design home's box go to the agent once this design opens.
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
      setDraftText({ text, nonce: Date.now(), send: true });
      setPanelState('chat');
    }
  }, [designId]);
  const [boxes, setBoxes] = useState<Boxes>({});
  const [editing, setEditing] = useState<{ board: string; id: string; caret?: number } | null>(null);
  // A text box open for its first words; it becomes an element only when it has words.
  const [pendingText, setPendingText] = useState<PendingText | null>(null);
  /** The board whose name is being typed in the bar, if any. */
  const [renaming, setRenaming] = useState<string | null>(null);
  useEffect(() => {
    hold(editing !== null);
  }, [editing, hold]);
  const onBoxes = useCallback((board: string, b: Record<string, BoxReport>) => setBoxes((prev) => ({ ...prev, [board]: b })), []);

  const page = pageId ?? design?.pages[0]?.id ?? null;
  const pasteCount = useRef(0);
  const chosen: Board[] = design ? design.boards.filter((b) => selected.includes(b.id)) : [];
  // With a sheet open on a phone the canvas is the space above it: fit the selected board into that space, so it stays in view.
  // The board list is read through a ref, so an edit made in the sheet does not move the view.
  const boardsNow = useRef<Board[]>([]);
  useEffect(() => {
    boardsNow.current = design?.boards ?? [];
  });
  const selectedBoardId = chosen[0]?.id ?? null;
  // With nothing selected the first board on the page is the one that stays in view.
  // The element boxes are read through a ref too: a change to the design must not move the view under the person.
  const boxesNow = useRef<Boxes>({});
  useEffect(() => {
    boxesNow.current = boxes;
  });
  useEffect(() => {
    if (!sheetOpen || size.w >= PHONE_WIDTH) return;
    const onPage = boardsNow.current.filter((b) => b.page === page);
    const board = onPage.find((x) => x.id === selectedBoardId) ?? onPage[0];
    if (!board) return;
    const focus = elSel && elSel.board === board.id && elSel.ids.length === 1 ? boxesNow.current[board.id]?.[elSel.ids[0]!] : undefined;
    setView(sheetView(board, size, focus));
  }, [sheetOpen, selectedBoardId, page, size, elSel]);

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

  // The chosen elements of one board, as the bar arranges them. Locked elements do not move, so they are left out.
  const elBoard = elementsChosen && design ? design.boards.find((b) => b.id === elementsChosen.board) ?? null : null;
  const elIds = elementsChosen?.ids ?? [];
  const elItems: ArrangeItem[] = elBoard
    ? elIds.flatMap((id) => {
        const box = boxes[elBoard.id]?.[id];
        const el = findElement(elBoard.root, id);
        if (!box || !el || el.locked) return [];
        return [{ id, box: { x: box.x, y: box.y, w: box.w, h: box.h }, style: el.style }];
      })
    : [];
  const elLocked = elBoard ? elIds.length > 0 && elIds.every((id) => findElement(elBoard.root, id)?.locked) : false;

  const groupElements = () => {
    if (!elBoard) return;
    const id = newRequestId().slice(0, 12);
    const ops = groupOps(elBoard, elIds, id);
    if (!ops.length) return;
    act(ops, `Grouped ${elIds.length} elements`);
    setElSel({ board: elBoard.id, ids: [id] });
  };

  const ungroupElements = () => {
    if (!elBoard || elIds.length !== 1) return;
    const group = findElement(elBoard.root, elIds[0]!);
    const ops = ungroupOps(elBoard, elIds[0]!);
    if (!group || !ops.length) return;
    act(ops, 'Ungrouped');
    setElSel({ board: elBoard.id, ids: group.children.flatMap((c) => ('tag' in c ? [c.id] : [])) });
  };

  const orderElements = (step: 'forward' | 'back') => {
    if (!elBoard) return;
    const ops = orderOps(elBoard, elIds, step);
    if (ops.length) act(ops, step === 'forward' ? 'Brought forward' : 'Sent back');
  };

  const duplicateElements = () => {
    if (!elBoard) return;
    const ops = duplicateElementOps(elBoard, elIds, () => newRequestId().slice(0, 12));
    if (!ops.length) return;
    act(ops, ops.length === 1 ? 'Duplicated an element' : `Duplicated ${ops.length} elements`);
    setElSel({ board: elBoard.id, ids: ops.flatMap((o) => (o.op === 'insert' ? [o.element.id] : [])) });
  };

  const lockElements = () => {
    if (!elBoard) return;
    const ops = lockOps(elBoard, elIds, !elLocked);
    if (ops.length) act(ops, elLocked ? 'Unlocked' : 'Locked');
  };

  const alignElements = (mode: AlignMode) => {
    if (!elBoard) return;
    const ops = alignElementOps(elBoard.id, elItems, mode);
    if (ops.length) act(ops, 'Aligned elements');
  };

  const spaceElements = (axis: 'x' | 'y') => {
    if (!elBoard) return;
    const ops = distributeElementOps(elBoard.id, elItems, axis);
    if (ops.length) act(ops, 'Spaced elements');
  };

  const duplicateSelected = () => (elementsChosen ? duplicateElements() : copyBoards(chosen, 'Duplicated', 40));

  // Everything the floating bar offers for the current selection, run by slot name.
  const runBar = (slot: BarSlot) => {
    const modes: Partial<Record<BarSlot, AlignMode>> = { 'align-left': 'left', 'align-centre-x': 'centre-x', 'align-right': 'right', 'align-top': 'top', 'align-centre-y': 'centre-y', 'align-bottom': 'bottom' };
    const mode = modes[slot];
    if (elementsChosen) {
      if (mode) alignElements(mode);
      else if (slot === 'distribute-x' || slot === 'distribute-y') spaceElements(slot === 'distribute-x' ? 'x' : 'y');
      else if (slot === 'group') groupElements();
      else if (slot === 'ungroup') ungroupElements();
      else if (slot === 'forward' || slot === 'back') orderElements(slot);
      else if (slot === 'duplicate') duplicateElements();
      else if (slot === 'lock') lockElements();
      else if (slot === 'delete') deleteSelected();
      return;
    }
    if (mode) alignSelected(mode);
    else if (slot === 'distribute-x' || slot === 'distribute-y') distributeSelected(slot === 'distribute-x' ? 'x' : 'y');
    else if (slot === 'duplicate') duplicateSelected();
    else if (slot === 'lock') toggleLock();
    else if (slot === 'rename' && chosen.length === 1) setRenaming(chosen[0]!.id);
    else if (slot === 'delete') deleteSelected();
  };

  // The last copy (boards or elements) is kept in this browser, so a paste works in another design and after a reload.
  // Pictures are copied from the design they came from when pasted. What could not be brought is said, not dropped.
  const copySelected = () => {
    if (!design) return;
    const picturesIn = (ids: string[]) => Object.fromEntries(ids.filter((a) => design.assets[a]).map((a) => [a, { name: design.assets[a]!.name, mime: design.assets[a]!.mime }]));
    if (elementsChosen) {
      const board = design.boards.find((b) => b.id === elementsChosen.board);
      const elements = board ? elementsChosen.ids.map((eid) => findElement(board.root, eid)).filter((e): e is DesignElement => Boolean(e)) : [];
      if (!elements.length) return;
      const assets = picturesIn(picturesInTrees(elements));
      const result = writeClip({ fromDesign: design.id, fromBoard: elementsChosen.board, boards: [], elements, assets });
      if (!result.ok) say(copyFailure(result.why));
      return;
    }
    if (!chosen.length) return;
    const result = writeClip({ fromDesign: design.id, fromBoard: chosen[0]!.id, boards: chosen, elements: [], assets: picturesIn(picturesInTrees(chosen.map((b) => b.root))) });
    if (!result.ok) say(copyFailure(result.why));
  };

  const pasteBoards = async () => {
    const copied = readClip();
    if (!copied || !design) return;
    pasteCount.current += 1;
    const pictures: Record<string, string> = {};
    const missing: string[] = [];
    for (const assetId of picturesUsedBy(copied)) {
      if (copied.fromDesign === design.id) {
        pictures[assetId] = assetId;
        continue;
      }
      const brought = await copyPicture(copied.fromDesign, design.id, assetId, copied.assets[assetId]);
      if (brought) pictures[assetId] = brought;
      else missing.push(copied.assets[assetId]?.name ?? assetId);
    }
    const into = copied.elements.length ? (elementsChosen ? { board: elementsChosen.board, parent: design.boards.find((b) => b.id === elementsChosen.board)?.root.id ?? '' } : pasteTarget()) : undefined;
    if (copied.elements.length && !into) return say('Choose a screen to paste the elements into.');
    const plan = planPaste({ target: design, clip: copied, nextId: () => newRequestId().slice(0, 12), offset: { dx: 40 * pasteCount.current, dy: 40 * pasteCount.current }, into, pictures });
    if (!plan.ops.length) return say(pasteReport(0, plan.removedLinks, missing) ?? 'Nothing could be pasted.');
    // Pasted elements step away from the originals, each further paste one step more, and the pasted ones are selected so they can be dragged.
    const pasteBoard = into ? design.boards.find((b) => b.id === into.board) : undefined;
    const parent = pasteBoard && into ? findElement(pasteBoard.root, into.parent) : null;
    const ops = plan.ops.map((op) => (op.op === 'insert' && into ? { ...op, element: offsetPasted([op.element], 16 * pasteCount.current, parent ?? null)[0]! } : op));
    act(ops, 'Pasted');
    if (into && plan.elementIds.length) {
      setElSel({ board: into.board, ids: plan.elementIds });
      setSelected([]);
    }
    if (plan.boardIds.length) setSelected(plan.boardIds);
    const report = pasteReport(plan.boardIds.length + plan.elementIds.length, plan.removedLinks, missing);
    if (report) say(report);
  };

  // A paste into a design copies each picture the copy uses: the files are read from the design they came from.
  const copyPicture = async (fromDesign: string, toDesign: string, assetId: string, meta: { name: string } | undefined): Promise<string | null> => {
    try {
      const got = await fetch(`/api/codesign/${fromDesign}/assets/${assetId}`);
      if (!got.ok) return null;
      const bytes = await got.blob();
      const res = await fetch(`/api/codesign/${toDesign}/assets`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-file-name': (meta?.name ?? 'picture').replace(/[^\x20-\x7e]/g, '_').slice(0, 120) }, body: bytes });
      const body = (await res.json().catch(() => ({}))) as { assetId?: string };
      return res.ok && body.assetId ? body.assetId : null;
    } catch {
      return null;
    }
  };

  const pasteTarget = (): { board: string; parent: string } | undefined => {
    const board = design?.boards.find((b) => b.id === selected[0]) ?? design?.boards[0];
    return board ? { board: board.id, parent: board.root.id } : undefined;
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
      setView(fitRect(bounds, size, Math.round(Math.min(80, Math.min(size.w, size.h) * 0.08)), { topRoom: LABEL_ROOM }));
      return;
    }
    // A phone fits the width of the board and starts at its top, so the board is as large as the screen allows.
    const pad = 16;
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (size.w - pad * 2) / Math.max(1, bounds.w)));
    setView({ zoom, x: bounds.x + bounds.w / 2 - size.w / 2 / zoom, y: bounds.y - 40 / zoom });
  }, [design, page, size]);

  // Open once, after the canvas has measured itself: where the person left this design, else the page as it opens best.
  // A phone opens on the first board fitted to the width. Changing page opens that page afresh.
  const firstOpen = useRef(true);
  useEffect(() => {
    if (design && measured && !fitted) {
      setFitted(true);
      const saved = firstOpen.current ? loadView(id) : null;
      firstOpen.current = false;
      const pageBoards = design.boards.filter((b) => b.page === page);
      setView(openingView({ boards: pageBoards, viewport: size, saved, phone: size.w < PHONE_WIDTH }));
    }
  }, [design, measured, fitted, id, page, size]);
  // Remember the view once it is open, so the next visit starts where this one stopped.
  useEffect(() => {
    if (fitted) saveView(id, view);
  }, [fitted, id, view]);

  /** The part of the board area that is in view, in board coordinates (the page's coordinates, as boards are placed). */
  const viewRect = () => {
    const a = screenToWorld(view, { x: 0, y: 0 });
    const b = screenToWorld(view, { x: size.w, y: size.h });
    return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  };

  /**
   * A text box opens for its first words on a board: at `at` (a click, board pixels) or in the part of the board in view. Nothing
   * is added to the design until the box has words, so an empty one leaves no step behind.
   */
  const startText = (boardId: string, at?: { x: number; y: number }) => {
    if (!design) return;
    const board = design.boards.find((b) => b.id === boardId);
    if (!board) return;
    const box = insertSizeFor('text', board);
    const spot = at ? placeAt(board, at, box) : clearSpot(visibleSpot(board, viewRect(), box), takenBoxes(board, boxes[board.id]), box, board);
    const id = newRequestId().slice(0, 12);
    setPendingText({ board: board.id, id, at: spot, size: box, el: newElement('text', id, spot, board) });
    setSelected([]);
    setElSel(null);
  };

  /** Ends the text box: its words become an element in one change, or nothing is added when there are no words. */
  const finishText = (typed: string | null) => {
    const pending = pendingText;
    setPendingText(null);
    const words = wordsToKeep(typed);
    const board = pending && design ? design.boards.find((b) => b.id === pending.board) : undefined;
    if (!pending || !words || !board) return;
    act([{ op: 'insert', board: board.id, at: { parent: board.root.id, index: board.root.children.length }, element: { ...pending.el, children: [{ text: words }] } }], 'Added text');
    setSelected([]);
    setElSel({ board: board.id, ids: [pending.id] });
  };

  // A new element lands where the person is looking: in the part of the board in view, sized to that board, and selected.
  const insertKind = (kind: InsertKind) => {
    if (!design || !page) return;
    const onPage = design.boards.filter((b) => b.page === page);
    const rect = viewRect();
    const board = boardInView(onPage, rect) ?? onPage[0];
    if (!board) return;
    if (kind === 'text') {
      startText(board.id);
      return;
    }
    const box = insertSizeFor(kind, board);
    const at = clearSpot(visibleSpot(board, rect, box), takenBoxes(board, boxes[board.id]), box, board);
    const id = newRequestId().slice(0, 12);
    act([{ op: 'insert', board: board.id, at: { parent: board.root.id, index: board.root.children.length }, element: newElement(kind, id, at, board) }], `Added ${INSERT_LABEL[kind].toLowerCase()}`);
    setSelected([]);
    setElSel({ board: board.id, ids: [id] });
  };

  // Pictures from a file, the clipboard or a drop; the hook places them and says what it did.
  const inserts = useInserts({ design: design ?? null, page, view, size, boxes, announce: setSaid, select: (board, id) => { setSelected([]); setElSel({ board, ids: [id] }); }, act: (ops, label) => act(ops, label) });

  const addNote = () => {
    if (!design || !page) return;
    const at = { x: Math.round(-view.x + size.w / view.zoom / 2 - 90), y: Math.round(-view.y + size.h / view.zoom / 2 - 60) };
    act([{ op: 'note.put', note: { id: newRequestId().slice(0, 12), page, kind: 'sticky', x: at.x, y: at.y, w: 180, h: 120, text: 'Note', colour: 'yellow' } }], 'Added a note');
  };

  // A new board of the chosen board's kind and size, to the right of the page's boards, and selected.
  const addBoard = () => {
    if (!design || !page) return;
    const onPage = design.boards.filter((b) => b.page === page);
    const source = chosen[0] ?? onPage[onPage.length - 1];
    const model: Board = source ?? {
      id: '', name: '', page, kind: 'screen', x: 0, y: 0, w: 1440, h: 900,
      root: { id: '', tag: 'div', style: { width: '1440px', height: '900px', background: 'var(--colour-paper)', color: 'var(--colour-ink)', 'font-family': 'var(--font-sans)', display: 'flex', 'flex-direction': 'column', padding: '64px', 'box-sizing': 'border-box' }, children: [] },
    };
    const id = newRequestId().slice(0, 12);
    const name = `${KIND_NAME[model.kind]} ${onPage.filter((b) => b.kind === model.kind).length + 1}`;
    const made = newBoardFrom(model, page, nextBoardPlace(onPage), id, newRequestId().slice(0, 12), name);
    act([{ op: 'board.add', board: made }], `Added ${name}`);
    setSelected([id]);
    setElSel(null);
  };

  /** Lays the page's boards out in rows of four, as one change that Undo takes back. */
  const wrapBoards = () => {
    if (!design || !page) return;
    const pageBoards = design.boards.filter((b) => b.page === page);
    const ops: DesignOp[] = wrapRows(pageBoards, 4, 48).flatMap((at) => {
      const b = pageBoards.find((x) => x.id === at.id)!;
      return b.x === at.x && b.y === at.y ? [] : [{ op: 'board.set' as const, board: b.id, set: { x: at.x, y: at.y } }];
    });
    if (ops.length) act(ops, 'Arranged the boards in rows');
  };

  /** On a phone: moves to the previous or next board on the page, fitted to the width. */
  const stepBoard = (step: 'next' | 'prev') => {
    if (!design || !page) return;
    const pageBoards = design.boards.filter((b) => b.page === page);
    const at = pageBoards.findIndex((b) => b.id === (chosen[0]?.id ?? pageBoards[0]?.id));
    const target = pageBoards[at + (step === 'next' ? 1 : -1)];
    if (!target) return;
    setSelected([target.id]);
    setElSel(null);
    setView(boardView(target, size, true));
  };

  const addPage = () => {
    if (!design) return;
    const name = nextPageName(design.pages.map((p) => p.name));
    const pageIdNew = newRequestId().slice(0, 12);
    act([{ op: 'page.put', page: { id: pageIdNew, name } }], `Added ${name}`);
    setPageId(pageIdNew);
  };

  // The key handler always runs this render's version, so the listeners are attached once and never re-subscribed.
  const keyDown = useRef<(e: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    keyDown.current = (e: KeyboardEvent) => {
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
        else if (edit === 'paste') pasteBoards();
        else if (edit === 'group') groupElements();
        else if (edit === 'ungroup') ungroupElements();
        else if (edit === 'forward' || edit === 'back') orderElements(edit);
        else if (elementsChosen) lockElements();
        else toggleLock();
        return;
      }
      if (helpFor(keyInput)) {
        e.preventDefault();
        setHelp(true);
        return;
      }
      const jump = boardJumpFor(keyInput);
      if (jump && design && page) {
        e.preventDefault();
        const onPage = design.boards.filter((b) => b.page === page);
        if (!chosen.length) {
          if (onPage[0]) setSelected([onPage[0].id]);
        } else {
          const next = jumpTarget(onPage, chosen[0]!.id, jump);
          if (next) setSelected([next]);
        }
        setElSel(null);
        return;
      }
      if (e.key === 'Enter' && !inField && chosen.length === 1 && !elementsChosen && !panHeld) {
        e.preventDefault();
        setRenaming(chosen[0]!.id);
        return;
      }
      if (insertMenuFor(keyInput) && !panHeld) {
        e.preventDefault();
        // Two Insert buttons exist, one per layout: the key opens the one that is on screen.
        const triggers = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-insert-trigger]'));
        (triggers.find((t) => t.offsetParent !== null) ?? triggers[0])?.click();
        return;
      }
      const insert = insertFor(keyInput);
      if (insert && !panHeld) {
        e.preventDefault();
        insertKind(insert);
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
  });
  useEffect(() => {
    const down = (e: KeyboardEvent) => keyDown.current(e);
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ') setPanHeld(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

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

  // The bar sits over the selection. It is hidden while a drag or a text edit runs, and when the selection is off screen.
  const barSelected = elementsChosen !== null || chosen.length > 0;
  const barState: BarState = {
    kind: elementsChosen ? 'elements' : 'boards',
    count: elementsChosen ? elIds.length : chosen.length,
    alignable: elItems.length,
    canGroup: elBoard !== null && groupOps(elBoard, elIds, 'probe').length > 0,
    canUngroup: elBoard !== null && elIds.length === 1 && ungroupOps(elBoard, elIds[0]!).length > 0,
  };
  const barAnchor = ((): Rect | null => {
    if (busy || editing || !barSelected) return null;
    let rect: Rect | null = null;
    if (elBoard) {
      const at = boardScreenRect(elBoard, view);
      const rs = elIds.flatMap((id) => {
        const b = boxes[elBoard.id]?.[id];
        return b ? [{ x: at.x + b.x * view.zoom, y: at.y + b.y * view.zoom, w: b.w * view.zoom, h: b.h * view.zoom }] : [];
      });
      rect = rs.length ? unionRect(rs) : null;
    } else {
      rect = unionRect(chosen.map((b) => boardScreenRect(b, view)));
    }
    if (!rect) return null;
    const onScreen = rect.x + rect.w > 0 && rect.y + rect.h > 0 && rect.x < size.w && rect.y < size.h;
    return onScreen ? rect : null;
  })();
  // What the bar must not cover: the other elements of the board, or the other boards on the page.
  const barOthers: Rect[] = !barSelected
    ? []
    : elBoard
      ? Object.entries(boxes[elBoard.id] ?? {}).flatMap(([id, b]) => {
          if (id === elBoard.root.id || elIds.includes(id)) return [];
          const at = boardScreenRect(elBoard, view);
          return [{ x: at.x + b.x * view.zoom, y: at.y + b.y * view.zoom, w: b.w * view.zoom, h: b.h * view.zoom }];
        })
      : design.boards.filter((b) => b.page === page && !chosen.includes(b)).map((b) => boardScreenRect(b, view));
  // The bars keep off every board name on the page, so a name is never covered.
  const nameRects: Rect[] = !barSelected ? [] : design.boards.filter((b) => b.page === page).map((b) => boardNameRect(boardScreenRect(b, view)));
  const barSlotList = barSelected ? barSlots(barState) : [];
  // A single text element gets the text bar over it: the element's own tools (duplicate, delete) stay on the selection bar.
  const textTarget = ((): { board: string; element: DesignElement; box: BoxReport; anchor: Rect } | null => {
    if (!elBoard || elIds.length !== 1 || busy) return null;
    const element = findElement(elBoard.root, elIds[0]!);
    const box = boxes[elBoard.id]?.[elIds[0]!];
    if (!element || !box || !isTextElement(element)) return null;
    const at = boardScreenRect(elBoard, view);
    return { board: elBoard.id, element, box, anchor: { x: at.x + box.x * view.zoom, y: at.y + box.y * view.zoom, w: box.w * view.zoom, h: box.h * view.zoom } };
  })();
  const barLocked = elementsChosen ? elLocked : chosen.every((b) => b.locked);
  // A chart or table gets its editor beside it, laid over the canvas, so the canvas never moves while it is edited.
  const gridTarget = ((): { board: Board; element: DesignElement; anchor: Rect } | null => {
    if (!elBoard || elIds.length !== 1) return null;
    const element = findElement(elBoard.root, elIds[0]!);
    const box = boxes[elBoard.id]?.[elIds[0]!];
    if (!element || !box) return null;
    const at = boardScreenRect(elBoard, view);
    return { board: elBoard, element, anchor: { x: at.x + box.x * view.zoom, y: at.y + box.y * view.zoom, w: box.w * view.zoom, h: box.h * view.zoom } };
  })();

  const zoomPercent = Math.round(view.zoom * 100);
  const insertItems = insertMenuItems({ text: () => insertKind('text'), rectangle: () => insertKind('rectangle'), circle: () => insertKind('circle'), line: () => insertKind('line'), arrow: () => insertKind('arrow'), picture: inserts.choosePicture, icon: inserts.openIcons, chart: inserts.placeChart, table: inserts.placeTable });
  const headerItems: HeaderItem[] = [
    { id: 'undo', label: canUndo ? 'Take back' : 'Nothing to take back yet', shortcut: '⌘Z', icon: Undo2, disabled: !canUndo, run: undo },
    { id: 'redo', label: canRedo ? 'Put back' : 'Nothing to put back yet', shortcut: '⇧⌘Z', icon: Redo2, disabled: !canRedo, run: redo },
    { id: 'note', label: 'Add a sticky note', icon: StickyNote, text: 'Note', desktopOnly: true, run: addNote },
    { id: 'add-board', label: 'Add a board', icon: Frame, run: addBoard, desktopOnly: true },
    ...(design.boards.filter((b) => b.page === page).length > 4 ? [{ id: 'wrap', label: 'Arrange the boards in rows', icon: LayoutGrid, run: wrapBoards, desktopOnly: true }] : []),
    { id: 'keys', label: 'Keys', shortcut: '?', icon: CircleQuestionMark, desktopOnly: true, run: () => setHelp(true) },
    { id: 'chat', label: panel === 'chat' ? 'Hide the chat' : 'Open the chat', icon: MessageSquare, text: 'Chat', alwaysText: true, pressed: panel === 'chat', run: () => setPanel(panel === 'chat' ? null : 'chat') },
    { id: 'zoom-out', label: view.zoom <= MIN_ZOOM ? 'Zoom out: already at the smallest size' : 'Zoom out', shortcut: '-', icon: Minus, disabled: view.zoom <= MIN_ZOOM, desktopOnly: true, run: () => setView((v) => zoomAt(v, { x: size.w / 2, y: size.h / 2 }, 0.8)) },
    { id: 'zoom', label: 'Zoom', text: `${zoomPercent}%`, readout: true, desktopOnly: true },
    { id: 'zoom-in', label: view.zoom >= MAX_ZOOM ? 'Zoom in: already at the largest size' : 'Zoom in', shortcut: '+', icon: Plus, disabled: view.zoom >= MAX_ZOOM, desktopOnly: true, run: () => setView((v) => zoomAt(v, { x: size.w / 2, y: size.h / 2 }, 1.25)) },
    { id: 'fit', label: 'Fit the page', shortcut: '⇧1', icon: Maximize2, text: 'Fit', run: fit },
    { id: 'actual', label: '100 per cent', shortcut: '⇧0', text: '100%', desktopOnly: true, run: () => setView((v) => zoomTo(v, size, 1)) },
    { id: 'versions', label: 'Versions', icon: Layers, text: 'Versions', run: () => setVersioning(true) },
    { id: 'export', label: 'Export', icon: Download, text: 'Export', run: () => setExporting(true) },
    { id: 'to-code', label: 'Hand to Code', icon: Code2, text: 'Hand to Code', run: () => setHanding(true) },
    // Not on the phone in this version: a link is made at the Mac (PHONE_HIDDEN).
    { id: 'share', label: 'Share a link', icon: Share2, text: 'Share', run: () => setSharing(true) },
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
          <span className="hidden md:inline-flex"><InsertMenu items={insertItems} /></span>
          {headerItems.map((item) =>
            item.readout ? (
              <span key={item.id} className={`w-12 text-center text-xs tabular-nums text-ink-300 ${item.desktopOnly ? 'hidden lg:inline' : ''}`}>{item.text}</span>
            ) : (
              <span key={item.id} className={headerSlotClass(item, PHONE_HIDDEN.has(item.id))}>
                <Tooltip text={item.label} shortcut={item.shortcut}>
                  <button type="button" onClick={item.run} disabled={item.disabled} aria-label={item.label} aria-pressed={item.pressed} className={BUTTON}>
                    {item.icon ? <item.icon size={16} strokeWidth={1.8} aria-hidden /> : null}
                    {item.text ? <span className={headerTextClass(item)}>{item.text}</span> : null}
                  </button>
                </Tooltip>
              </span>
            ),
          )}
          <PhoneMoreMenu designId={design.id} title={design.title} onExport={() => setExporting(true)} onHandToCode={() => setHanding(true)} onPresent={() => router.push(`/codesign/${design?.id ?? id}/present`)} onActual={() => setView((v) => zoomTo(v, size, 1))} />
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
          <InsertMenu items={insertItems} />
          {headerItems.filter((item) => PHONE_TOOLBAR.has(item.id)).map((item) => (
            <button key={item.id} type="button" onClick={item.run} disabled={item.disabled} aria-label={item.label} className={BUTTON}>
              {item.icon ? <item.icon size={16} strokeWidth={1.8} aria-hidden /> : null}
              {item.text ? <span className={item.alwaysText ? undefined : 'sr-only'}>{item.text}</span> : null}
            </button>
          ))}
        </div>
      </div>
      {design ? <ExportMenu designId={design.id} boards={readingOrder(design.boards, design.pages).map((b) => ({ id: b.id, name: b.name, w: b.w, h: b.h }))} open={exporting} onOpenChange={setExporting} /> : null}
      {design && versioning ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/70 p-4">
          <VersionsPanel designId={design.id} boards={readingOrder(design.boards, design.pages).map((b) => ({ id: b.id, name: b.name, w: b.w, h: b.h }))} currentBoardId={selectedBoardId ?? undefined} onClose={() => setVersioning(false)} />
        </div>
      ) : null}
      {design && handing ? <HandToCode designId={design.id} title={design.title} onClose={() => setHanding(false)} /> : null}
      {design && sharing ? <ShareDialog designId={design.id} onClose={() => setSharing(false)} onSendToChat={(text) => { setDraftText({ text, nonce: Date.now() }); setPanel('chat'); setSharing(false); }} /> : null}
      {notice ? (
        <div role="alert" className="flex items-center justify-between gap-3 border-b border-ink-800 bg-ink-900 px-3 py-2 text-sm text-ink-100">
          <span>{notice}</span>
          <button type="button" onClick={clearNotice} className="text-ink-400 hover:text-ink-100">Dismiss</button>
        </div>
      ) : null}
      {inserts.iconsOpen ? <IconPicker onPick={inserts.placeIcon} onClose={inserts.closeIcons} /> : null}
      {inserts.note ? (
        <div role="alert" className="flex items-center justify-between gap-3 border-b border-ink-800 bg-ink-900 px-3 py-2 text-sm text-ink-100">
          <span>{inserts.note}</span>
          <button type="button" onClick={inserts.clearNote} className="text-ink-400 hover:text-ink-100">Dismiss</button>
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1" {...inserts.dropProps}>
        <div className={panel && !sheetOpen ? 'relative hidden min-h-0 flex-1 md:flex' : sheetOpen ? 'relative flex min-h-0 flex-1 max-md:h-[40%] max-md:w-full max-md:flex-none' : 'relative flex min-h-0 flex-1'}>
          {chosen.length > 0 ? (
            <div role="toolbar" aria-label="Selection" className="absolute inset-x-0 top-0 z-30 flex flex-wrap items-center gap-1 border-b border-ink-800 bg-ink-900/95 px-3 py-1">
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
          pendingText={pendingText}
          onPendingText={finishText}
          onTextAt={(boardId, at) => startText(boardId, at)}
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
        {size.w < PHONE_WIDTH && !sheetOpen && !textTarget && design.boards.some((b) => b.page === page) ? (() => {
          const pageBoards = design.boards.filter((b) => b.page === page);
          const current = pageBoards.find((b) => b.id === (chosen[0]?.id ?? pageBoards[0]?.id)) ?? pageBoards[0]!;
          const at = pageBoards.indexOf(current);
          return (
            <nav aria-label="Boards" className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-md border border-ink-800 bg-ink-900 p-1 shadow-lg">
              <IconButton size="sm" icon={ChevronLeft} label={at <= 0 ? 'Previous board: this is the first' : 'Previous board'} disabled={at <= 0} onClick={() => stepBoard('prev')} />
              <button type="button" onClick={() => setView(boardView(current, size, true))} className="max-w-40 truncate px-2 text-sm text-ink-100">
                {current.name} <span className="text-ink-400 tabular-nums">{at + 1} of {pageBoards.length}</span>
              </button>
              <IconButton size="sm" icon={ChevronRight} label={at >= pageBoards.length - 1 ? 'Next board: this is the last' : 'Next board'} disabled={at >= pageBoards.length - 1} onClick={() => stepBoard('next')} />
            </nav>
          );
        })() : null}
        {textTarget && !(sheetOpen && size.w < PHONE_WIDTH) ? (
          <TextBar
            board={textTarget.board}
            element={textTarget.element}
            tokens={design.tokens}
            box={textTarget.box}
            anchor={textTarget.anchor}
            dock={size.w < PHONE_WIDTH}
            room={size}
            onPlaced={setTextBox}
            onMenuOpen={setTextMenuOpen}
            avoid={design.boards.filter((b) => b.page === page).flatMap((b) => {
              const at = boardScreenRect(b, view);
              return b.id === textTarget.board ? [boardNameRect(at)] : [at, boardNameRect(at)];
            })}
            linkTargets={design.boards.filter((b) => b.page === page).map((b) => ({ label: b.name, href: `#${b.root.id}` }))}
            apply={(ops, label, merge) => act(ops, label, merge)}
          />
        ) : null}
        <SelectionBar
          anchor={textMenuOpen ? null : barAnchor}
          room={size}
          others={[...nameRects, ...barOthers]}
          bars={textTarget && textBox ? [textBox] : undefined}
          slots={barSlotList}
          lockedAll={barLocked}
          away={panel !== null}
          onRun={runBar}
          rename={renaming && chosen.length === 1 && chosen[0]!.id === renaming ? {
            value: chosen[0]!.name,
            onCommit: (name) => {
              const next = name.trim();
              setRenaming(null);
              if (next && next !== chosen[0]!.name) act([{ op: 'board.set', board: renaming, set: { name: next } }], 'Renamed the board');
            },
            onCancel: () => setRenaming(null),
          } : undefined}
        />
        {gridTarget && (chartSpecOf(gridTarget.element) || tableGridOf(gridTarget.element)) ? (
          <InsertEditor key={gridTarget.element.id} board={gridTarget.board} element={gridTarget.element} act={act} anchor={gridTarget.anchor} room={size} phone={size.w < PHONE_WIDTH} onClose={() => setElSel(null)} />
        ) : null}
      </div>
      <footer className="flex items-center justify-between border-t border-ink-800 px-3 py-1 text-xs text-ink-400">
        <span role="status">{SYNC_TEXT[sync]}</span>
        <span className="sr-only" aria-live="polite">{said}</span>
        <span className="hidden whitespace-nowrap min-[380px]:inline md:hidden">Full toolbar needs a larger screen</span>
        <span className="whitespace-nowrap">{(() => { const n = design.boards.filter((b) => b.page === page).length; return `${n} ${n === 1 ? 'board' : 'boards'}`; })()}</span>
      </footer>
      {help ? <HelpSheet onClose={() => setHelp(false)} /> : null}
    </section>
  );
}

