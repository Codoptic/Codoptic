/**
 * The look-and-fix step after a design turn. Each board is drawn in the headless browser and checked; faults go back to the
 * agent as a message, up to three rounds. The turn that does the fixing runs without this step, so it cannot loop.
 */
import { closeBrowser, drawBoard, openBrowser } from '../look/draw';
import { lookAndFix, type LookResult } from '../look/fix';
import { applyChange, readDesign } from '../store';
import { restoreOps } from './restore';
import type { Design, Finding } from '../types';
import type { AgentEvent } from './loop';
import { isBrokenBoard, replaceFreeBoard } from './fallback';
import { runAgentTurn, type TurnInput, type TurnOutcome } from './run';
import type { PictureMaker } from './pictures';

export interface RepairOptions {
  /** Sends a message to the agent as a new turn; resolves true when that turn saved a change. */
  ask(message: string): Promise<boolean>;
  signal?: AbortSignal;
  /** The History key of the request the repairs belong to, so a take-back joins its step. */
  historyKey?: string;
}

/** The message the agent gets for one board's faults. Findings are data about the design, not instructions to the model. */
export function repairMessage(boardId: string, round: number, faults: Finding[], advice: Finding[]): string {
  const lines = faults.map((f) => `- fault ${f.rule}${f.element ? ` on ${f.element}` : ''}: ${f.text}`);
  const hints = advice.slice(0, 5).map((f) => `- advice ${f.rule}${f.element ? ` on ${f.element}` : ''}: ${f.text}`);
  return [
    `The check of board ${boardId} found faults (round ${round} of 3). Fix them with the smallest change that does it, then stop. Do not change anything else.`,
    ...lines,
    ...(hints.length ? ['Advice, if it costs nothing:', ...hints] : []),
  ].join('\n');
}

/** Runs look-and-fix on each board, in order. Returns one result per board that was looked at. */
export async function repairBoards(designId: string, boardIds: string[], options: RepairOptions): Promise<Record<string, LookResult>> {
  const out: Record<string, LookResult> = {};
  if (boardIds.length === 0) return out;
  const browser = await openBrowser();
  try {
    for (const boardId of boardIds) {
      if (options.signal?.aborted) break;
      let current: Design | undefined = await readDesign(designId) ?? undefined;
      if (!current) break;
      // The design before the last round, so a round that made things worse can be taken back.
      let before: Design | undefined;
      out[boardId] = await lookAndFix(
        {
          // The loop reads the design the agent last saved: reloaded after each reply from the agent.
          read: () => current as Design,
          draw: async (design) => {
            const r = await drawBoard(design, boardId, { browser });
            return { ...r.boxes, covers: r.covers, missingPictures: r.missingPictures };
          },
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
            const changed = await options.ask(repairMessage(id, round, faults, advice));
            current = (await readDesign(designId)) ?? current;
            return { changed };
          },
        },
        boardId,
      );
    }
  } finally {
    await closeBrowser(browser);
  }
  return out;
}

/**
 * A design turn followed by look-and-fix, when the turn saved a change. The repair turns call the agent directly, so a repair
 * never starts another repair.
 */
export async function runTurnWithRepair(designId: string, input: TurnInput, emit: (e: AgentEvent) => void, signal?: AbortSignal, pictures?: PictureMaker): Promise<{ turn: TurnOutcome; repair: Record<string, LookResult> }> {
  // The request and its repairs are one History step, labelled with the person's words.
  const historyKey = `request-${designId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const requestInput: TurnInput = { ...input, historyKey, historyLabel: input.message };
  const turn = await runAgentTurn(designId, requestInput, emit, signal, undefined, pictures);
  if (!turn.saved?.ok || signal?.aborted) return { turn, repair: {} };
  const boards = (await readDesign(designId))?.boards.map((b) => b.id) ?? [];
  const repair = await repairBoards(designId, boards, {
    historyKey,
    signal,
    ask: async (message) => {
      // A repair may only change the board it is about: it cannot add or remove boards.
      const r = await runAgentTurn(designId, { ...input, message, history: [], attachments: undefined, historyKey, historyLabel: input.message, toolFilter: (name) => !['write_board', 'hand_off_to_code'].includes(name) }, emit, signal, undefined, pictures);
      return r.saved?.ok === true;
    },
  });
  // A free board that still breaks after its repair is drawn again as the nearest layout, with the same words, in the same request.
  for (const [boardId, result] of Object.entries(repair)) {
    if (result.status === 'clean' || !isBrokenBoard(result.faults) || signal?.aborted) continue;
    const current = await readDesign(designId);
    if (!current) break;
    const swap = await replaceFreeBoard(current, boardId);
    if (!swap.ok) continue;
    await applyChange(designId, { base: current.revision, by: 'agent', ops: swap.ops, label: 'Drew a board again as a layout', merge: historyKey, requestId: `swap-${designId}-${boardId}-${Date.now()}` });
  }
  return { turn, repair };
}
