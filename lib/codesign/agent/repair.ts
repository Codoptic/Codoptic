/**
 * The look-and-fix step after a design turn. Each board is drawn in the headless browser and checked; faults go back to the
 * agent as a message, up to three rounds. The turn that does the fixing runs without this step, so it cannot loop.
 */
import { closeBrowser, drawBoard, openBrowser } from '../look/draw';
import { faultKey, findingsOf, lookAndFix, type LookResult } from '../look/fix';
import { applyChange, readDesign, readHistory } from '../store';
import { restoreOps } from './restore';
import type { Board, Design, Finding } from '../types';
import type { AgentEvent, TurnStream } from './loop';
import { isBrokenBoard, replaceFreeBoard } from './fallback';
import { grownIn, largestThatFits, rewordedIn, sizeNotes, withOldSizes, withRealSizes } from './ease';
import { repairLayoutByCode } from './layout-repair';
import { adjustedBoardIds } from './adjusted';
import { isBlankBoard } from './layout-tools';
import { runAgentTurn, type TurnInput, type TurnOutcome } from './run';
import type { PictureMaker } from './pictures';

export interface RepairOptions {
  /** Sends a message to the agent as a new turn; resolves true when that turn saved a change. */
  ask(message: string): Promise<boolean>;
  signal?: AbortSignal;
  /** The History key of the request the repairs belong to, so a take-back joins its step. */
  historyKey?: string;
  /**
   * The board as it was before the request, when the request changed a board that already had work on it. Such a board is never
   * drawn again from its layout: that threw away the change just asked for, and every edit made by hand (31 Dec 2026).
   */
  was?(boardId: string): Board | undefined;
  /** A board the request made and then changed in a way a redraw would lose. Code does not draw it again from its layout. */
  adjusted?(boardId: string): boolean;
  /** What the person asked for, so a repair keeps it. */
  request?: string;
}

/** The message the agent gets for one board's faults. Findings are data about the design, not instructions to the model. */
export function repairMessage(boardId: string, round: number, faults: Finding[], advice: Finding[], request?: string): string {
  const lines = faults.map((f) => `- fault ${f.rule}${f.element ? ` on ${f.element}` : ''}: ${f.text}`);
  const hints = advice.slice(0, 5).map((f) => `- advice ${f.rule}${f.element ? ` on ${f.element}` : ''}: ${f.text}`);
  return [
    `The check of board ${boardId} found faults (round ${round} of 3). Fix them with the smallest change that does it, then stop. Do not change anything else.`,
    ...(request ? [`The person asked: "${request.replace(/\s+/g, ' ').trim().slice(0, 300)}". Keep that change. Make room for it (the height of its row, its padding, a smaller neighbour) and do not undo it.`] : []),
    ...lines,
    ...(hints.length ? ['Advice, if it costs nothing:', ...hints] : []),
  ].join('\n');
}

/** What a repair found for one board: the look result. */
export type BoardRepair = LookResult & { notes?: string[]; /** Puts the sizes the board really has into the reply. */ correct?: (text: string) => string };

/** Runs look-and-fix on each board, in order. A board made from a layout is first repaired by code, then looked at again. */
export async function repairBoards(designId: string, boardIds: string[], options: RepairOptions): Promise<Record<string, BoardRepair>> {
  const out: Record<string, BoardRepair> = {};
  if (boardIds.length === 0) return out;
  const browser = await openBrowser();
  try {
    for (const boardId of boardIds) {
      if (options.signal?.aborted) break;
      let current: Design | undefined = await readDesign(designId) ?? undefined;
      if (!current) break;
      // A board made from a layout is repaired by code first. The model is asked only about what code could not make clean.
      const was = options.was?.(boardId);
      const asked = current.boards.find((b) => b.id === boardId);
      const drawn = async (design: Design) => {
        const r = await drawBoard(design, boardId, { browser });
        return { ...r.boxes, covers: r.covers, missingPictures: r.missingPictures };
      };
      const withBoard = (board: Board): Design => ({ ...current!, boards: current!.boards.map((b) => (b.id === boardId ? board : b)) });
      const known = was ? new Set(findingsOf(withBoard(was), boardId, await drawn(withBoard(was))).faults.map(faultKey)) : undefined;
      const faultsOf = async (board: Board) => findingsOf(withBoard(board), boardId, await drawn(withBoard(board))).faults.filter((f) => !known?.has(faultKey(f)));
      const put = async (board: Board, label: string) => {
        const now = await readDesign(designId);
        const index = now?.boards.findIndex((b) => b.id === boardId) ?? -1;
        if (!now || index < 0) return;
        await applyChange(designId, { base: now.revision, by: 'agent', ops: [{ op: 'board.remove', board: boardId }, { op: 'board.add', board, index }], label, merge: options.historyKey, requestId: `fit-${designId}-${boardId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` });
        current = (await readDesign(designId)) ?? current;
      };
      const grown = was && asked ? grownIn(was, asked) : [];
      // Code makes the change fit first: a model asked to repair "bigger" makes it small again. The model gets what code cannot do.
      if (was && asked && (await faultsOf(asked)).length) {
        const fitted = await largestThatFits(asked, [...grown, ...rewordedIn(was, asked)], async (b) => (await faultsOf(b)).length === 0);
        if (fitted) await put(fitted, 'Made the change fit');
      }
      const picked = was || options.adjusted?.(boardId) ? undefined : await repairLayoutByCode(current, boardId, browser).catch(() => undefined);
      if (picked?.changed) {
        const board = current.boards.find((b) => b.id === boardId);
        const saved = await applyChange(designId, { base: current.revision, by: 'agent', ops: picked.ops, label: `Drew ${board?.name ?? boardId} again with another layout`, merge: options.historyKey, requestId: `layout-${designId}-${boardId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` });
        if (saved.ok) current = (await readDesign(designId)) ?? current;
      }
      // The design before the last round, so a round that made things worse can be taken back.
      let before: Design | undefined;
      const look = await lookAndFix(
        {
          // The loop reads the design the agent last saved: reloaded after each reply from the agent.
          read: () => current as Design,
          draw: drawn,
          known,
          revert: async () => {
            // Only the repair's own changes go back. An undo would remove the whole History step, which holds the request's work too.
            const now = await readDesign(designId);
            if (before && now) {
              const ops = restoreOps(before, now);
              if (ops.length) {
                await applyChange(designId, { base: now.revision, by: 'agent', ops, label: 'Took back a repair that did not help', merge: options.historyKey, requestId: `repair-back-${designId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` });
              }
            }
            current = (await readDesign(designId)) ?? current;
          },
          askAgent: async ({ boardId: id, round, faults, advice }) => {
            before = (await readDesign(designId)) ?? undefined;
            const changed = await options.ask(repairMessage(id, round, faults, advice, was ? options.request : undefined));
            current = (await readDesign(designId)) ?? current;
            return { changed };
          },
        },
        boardId,
      );
      out[boardId] = look;
      const now = current.boards.find((b) => b.id === boardId);
      if (!was || !asked || !now || !grown.length) continue;
      // Nothing bigger fits. A size given as a number is the person's to have; for "bigger", a whole board is worth more than a
      // broken one, so the old size stays and the reply says why.
      if (look.status !== 'clean' && !/\d\s*(?:px|pt|pixels|points)\b/i.test(options.request ?? '')) {
        const old = withOldSizes(asked, grown);
        const faults = await faultsOf(old);
        if (faults.length < look.faults.length) {
          await put(old, 'Kept the old size, which fits');
          out[boardId] = { ...look, status: faults.length ? 'handed-over' : 'clean', faults };
        }
      }
      const final = current.boards.find((b) => b.id === boardId) ?? now;
      out[boardId]!.notes = sizeNotes(final, grown);
      out[boardId]!.correct = (text) => withRealSizes(text, final, grown);
    }
  } finally {
    await closeBrowser(browser);
  }
  return out;
}

/** The plain sentence that names a board's faults for the person. One per board, whatever the number of faults. */
export function faultSentence(faults: Finding[]): string {
  const fit = faults.some((f) => FIT_RULES.has(f.rule));
  const colour = faults.some((f) => f.rule === 'contrast');
  const other = faults.some((f) => !FIT_RULES.has(f.rule) && f.rule !== 'contrast');
  const parts = [
    fit ? 'some words do not fit. Shorten them or pick another layout.' : '',
    colour ? 'some text is hard to read on its background. Pick another colour or another layout.' : '',
    other ? 'a check found a fault. Look at the board, or ask for it to be changed.' : '',
  ];
  return parts.filter(Boolean).join(' ');
}

const FIT_RULES = new Set<Finding['rule']>(['overflow', 'clipped', 'outside', 'overlap', 'covered', 'word-split']);

/** The lines the reply adds for the boards a repair could not finish, each board named once. */
export function repairNotes(repair: Record<string, BoardRepair>, names: Record<string, string>): string[] {
  const lines: string[] = [];
  for (const [boardId, r] of Object.entries(repair)) {
    const name = names[boardId] ?? boardId;
    lines.push(...(r.notes ?? []));
    if (r.status !== 'clean' && r.faults.length > 0) lines.push(`${name}: ${faultSentence(r.faults)}`);
  }
  return lines;
}

/**
 * A design turn followed by look-and-fix, when the turn saved a change. The repair turns call the agent directly, so a repair
 * never starts another repair.
 */
export async function runTurnWithRepair(designId: string, input: TurnInput, emit: (e: AgentEvent) => void, signal?: AbortSignal, pictures?: PictureMaker, stream?: TurnStream): Promise<{ turn: TurnOutcome; repair: Record<string, BoardRepair> }> {
  // The request and its repairs are one History step, labelled with the person's words.
  const historyKey = `request-${designId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const requestInput: TurnInput = { ...input, historyKey, historyLabel: input.message };
  // The turn is over for the person only after the repairs, so its "done" waits for them, and the reply is sent once, as it stands
  // then: with the sample facts to check and the boards not drawn. Before 31 Dec 2026 that reply never left the server.
  const before = await readDesign(designId);
  const start = new Map(before?.boards.map((b) => [b.id, b]) ?? []);
  const startRevision = before?.revision ?? 0;
  const turn = await runAgentTurn(designId, requestInput, (e) => { if (e.type !== 'done') emit(e); }, signal, stream, pictures);
  const close = (text: string): TurnOutcome => {
    // With no model set up nothing was tried, so there is nothing to say about the boards: the message alone says what to do.
    if (text.trim() && turn.code !== 'no_model') emit({ type: 'reply', text });
    emit({ type: 'done', reason: turn.reason === 'stale' || turn.reason === 'missing' ? 'error' : turn.reason, text, ...(turn.message ? { message: turn.message } : {}), ...(turn.code ? { code: turn.code } : {}) });
    return { ...turn, text };
  };
  if (!turn.saved?.ok || signal?.aborted) return { turn: close(turn.text), repair: {} };
  // Only what this request changed is looked at. A fault on another board is the person's to see, not to be redrawn unasked.
  const boards = ((await readDesign(designId))?.boards ?? []).filter((b) => JSON.stringify(b) !== JSON.stringify(start.get(b.id))).map((b) => b.id);
  const drawnBy = new Map((await readDesign(designId))?.boards.map((b) => [b.id, b.fill?.layout]) ?? []);
  /** The board as it was, unless this request drew it: a new one, a blank one that was filled, or one given another layout. */
  const was = (id: string): Board | undefined => {
    const old = start.get(id);
    return old && !isBlankBoard(old) && old.fill?.layout === drawnBy.get(id) ? old : undefined;
  };
  // What a repair says is not for the person: it said "Fixed both faults" of a repair that was then taken back.
  const onlyChanges = (e: AgentEvent) => { if (e.type === 'tool') emit(e); };
  // The boards this request adjusted after making them: the layout repair leaves those as the person left them.
  const adjusted = adjustedBoardIds(await readHistory(designId, startRevision), (await readDesign(designId)) ?? { boards: [] });
  const repair = await repairBoards(designId, boards, {
    historyKey,
    signal,
    was,
    adjusted: (id) => adjusted.has(id),
    request: input.message,
    ask: async (message) => {
      // A repair may only change the board it is about: it cannot add or remove boards.
      const r = await runAgentTurn(designId, { ...input, message, history: [], attachments: undefined, historyKey, historyLabel: input.message, toolFilter: (name) => !['write_board', 'hand_off_to_code'].includes(name) }, onlyChanges, signal, undefined, pictures);
      return r.saved?.ok === true;
    },
  });
  // A free board that still breaks after its repair is drawn again as the nearest layout, with the same words, in the same request.
  const swapped: string[] = [];
  for (const [boardId, result] of Object.entries(repair)) {
    if (result.status === 'clean' || was(boardId) || !isBrokenBoard(result.faults) || signal?.aborted) continue;
    const current = await readDesign(designId);
    if (!current) break;
    const swap = await replaceFreeBoard(current, boardId);
    if (!swap.ok) continue;
    await applyChange(designId, { base: current.revision, by: 'agent', ops: swap.ops, label: 'Drew a board again as a layout', merge: historyKey, requestId: `swap-${designId}-${boardId}-${Date.now()}` });
    swapped.push(boardId);
  }
  // A swapped board is looked at again, so the reply names it only if it still has faults.
  if (swapped.length && !signal?.aborted) {
    const browser = await openBrowser();
    try {
      for (const boardId of swapped) {
        const d = await readDesign(designId);
        if (!d) break;
        const found = findingsOf(d, boardId, await drawBoard(d, boardId, { browser }).then((r) => ({ ...r.boxes, covers: r.covers, missingPictures: r.missingPictures })));
        repair[boardId] = { ...repair[boardId]!, status: found.faults.length ? 'handed-over' : 'clean', faults: found.faults, advice: found.advice };
      }
    } finally {
      await closeBrowser(browser);
    }
  }
  // The reply names each board that still has faults, once, and any words a layout had to leave out.
  const current = await readDesign(designId);
  const names = Object.fromEntries((current?.boards ?? []).map((b) => [b.id, b.name]));
  const notes = repairNotes(repair, names);
  const said = Object.values(repair).reduce((text, r) => r.correct?.(text) ?? text, turn.text);
  return { turn: close([said, ...(signal?.aborted ? [] : notes)].filter(Boolean).join('\n\n')), repair };
}
