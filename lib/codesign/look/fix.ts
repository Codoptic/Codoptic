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
}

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

/** Better means fewer faults, or the same faults and fewer pieces of advice. */
export function isBetter(now: { faults: number; advice: number }, before: { faults: number; advice: number }): boolean {
  return now.faults < before.faults || (now.faults === before.faults && now.advice < before.advice);
}

/**
 * The findings a repair can act on. A font notice (a font the browser did not load) is left out: no edit by the agent can
 * install a font, so it never starts a repair and is never shown to the model.
 */
export function actionableFindings(findings: Finding[]): Finding[] {
  return findings.filter((f) => f.rule !== 'font');
}

export async function lookAndFix(ports: LookPorts, boardId: string): Promise<LookResult> {
  let rounds = 0;
  let previous: { ids: string[]; faults: Finding[]; advice: Finding[] } | undefined;
  for (;;) {
    const design = ports.read();
    const boxes = await ports.draw(design);
    const covers = boxes.covers ? { [boxes.board]: boxes.covers } : undefined;
    const findings = actionableFindings(checkDesign({ design, measured: [boxes], covers }).filter((f) => f.board === boardId));
    // A picture the store could not read is a fault here, so repair must fix or replace it rather than leave a grey box.
    const missing: Finding[] = (boxes.missingPictures ?? []).map((assetId) => ({
      rule: 'image' as const,
      level: 'fault' as const,
      board: boardId,
      text: `A picture (${assetId}) could not be read from the design, so nothing is drawn in its place. Replace it or remove it.`,
    }));
    const faults = [...findings.filter((f) => f.level === 'fault'), ...missing];
    const advice = findings.filter((f) => f.level === 'advice');
    const ids = design.boards.map((b) => b.id);
    if (previous) {
      const sameBoards = ids.length === previous.ids.length && ids.every((id, i) => id === previous!.ids[i]);
      const worse = !isBetter({ faults: faults.length, advice: advice.length }, { faults: previous.faults.length, advice: previous.advice.length });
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
