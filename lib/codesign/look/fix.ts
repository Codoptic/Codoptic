import { checkDesign } from '../checks';
import type { BoardBoxes, Design, Finding } from '../types';

export type DrawnBoard = BoardBoxes & { covers?: Record<string, string[]>; missingPictures?: string[] };

/** Rounds the agent may be asked for one board. */
export const MAX_LOOK_ROUNDS = 3;

export interface LookPorts {
  read(): Design;
  draw(design: Design): Promise<DrawnBoard>;
  /** Optional picture of the board, for a model that can see pictures. */
  picture?(design: Design): Promise<Buffer | undefined>;
  /** The agent makes its changes here. `changed` is false when it made none, which ends the loop. */
  askAgent(input: { boardId: string; round: number; faults: Finding[]; advice: Finding[]; picture?: Buffer }): Promise<{ changed: boolean }>;
  /** Takes back the agent's last change. Used when a round did not make the board better, or changed the list of boards. */
  revert?(): Promise<void>;
  /** Faults that were there before the request, as `faultKey` names them. They are not the request's to fix. */
  known?: ReadonlySet<string>;
}

/** One fault, by its rule and element, so the same fault is known again in a later drawing. */
export const faultKey = (f: Finding): string => `${f.rule} ${f.element ?? ''}`;

export interface LookResult {
  /**
   * clean: no faults. handed-over: faults left after the rounds. no-change: the agent stopped without changing anything.
   * reverted: the last round was taken back because it did not lower the faults (or changed the boards); the board is as it was.
   */
  status: 'clean' | 'handed-over' | 'no-change' | 'reverted';
  /** How many times the agent was asked. */
  rounds: number;
  faults: Finding[];
  advice: Finding[];
  /** Why a round was taken back, when it was. */
  reason?: string;
}

/**
 * The findings a repair can act on. A font notice (a font the browser did not load) is left out: no edit by the agent can
 * install a font, so it never starts a repair and is never shown to the model.
 */
export function actionableFindings(findings: Finding[]): Finding[] {
  return findings.filter((f) => f.rule !== 'font');
}

/**
 * The faults and advice of one drawn board: the measured checks, the font notices left out, and a picture the store could not
 * read (a fault, so a repair fixes or replaces it rather than leaving a grey box).
 */
export function findingsOf(design: Design, boardId: string, drawn: DrawnBoard): { faults: Finding[]; advice: Finding[] } {
  const covers = drawn.covers ? { [drawn.board]: drawn.covers } : undefined;
  const findings = actionableFindings(checkDesign({ design, measured: [drawn], covers }).filter((f) => f.board === boardId));
  const missing: Finding[] = (drawn.missingPictures ?? []).map((assetId) => ({
    rule: 'image' as const,
    level: 'fault' as const,
    board: boardId,
    text: `A picture (${assetId}) could not be read from the design, so nothing is drawn in its place. Replace it or remove it.`,
  }));
  return { faults: [...findings.filter((f) => f.level === 'fault'), ...missing], advice: findings.filter((f) => f.level === 'advice') };
}

export async function lookAndFix(ports: LookPorts, boardId: string): Promise<LookResult> {
  let rounds = 0;
  let previous: { ids: string[]; faults: Finding[]; advice: Finding[] } | undefined;
  for (;;) {
    const design = ports.read();
    const boxes = await ports.draw(design);
    const found = findingsOf(design, boardId, boxes);
    const faults = ports.known ? found.faults.filter((f) => !ports.known!.has(faultKey(f))) : found.faults;
    const { advice } = found;
    const ids = design.boards.map((b) => b.id);
    if (previous) {
      const sameBoards = ids.length === previous.ids.length && ids.every((id, i) => id === previous!.ids[i]);
      // A round is kept only when the measured faults went down. Advice alone does not keep it.
      const worse = faults.length >= previous.faults.length;
      if (!sameBoards || worse) {
        await ports.revert?.();
        return {
          status: 'reverted',
          rounds,
          faults: previous.faults,
          advice: previous.advice,
          reason: sameBoards ? 'the faults did not go down' : 'the change added or removed a board',
        };
      }
    }
    if (faults.length === 0) return { status: 'clean', rounds, faults, advice };
    if (rounds >= MAX_LOOK_ROUNDS) return { status: 'handed-over', rounds, faults, advice };
    rounds += 1;
    previous = { ids, faults, advice };
    const picture = ports.picture ? await ports.picture(design) : undefined;
    const reply = await ports.askAgent({ boardId, round: rounds, faults, advice, picture });
    if (!reply.changed) return { status: 'no-change', rounds, faults, advice };
  }
}
