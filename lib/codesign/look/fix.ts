/**
 * Look and fix: draw a board, run the checks, give the agent what is wrong, and repeat. At most three rounds. The loop never
 * changes the design itself; the agent does, through its tools, and the loop only reads the result again.
 */
import type { BoardBoxes, Design, Finding } from '../types';

/** What drawing a board gives: its measured boxes, and what the browser drew over each text element. */
export type DrawnBoard = BoardBoxes & { covers?: Record<string, string[]> };
import { checkDesign } from '../checks';

export const MAX_LOOK_ROUNDS = 3;

export interface LookPorts {
  read(): Design;
  draw(design: Design): Promise<DrawnBoard>;
  /** Optional picture of the board, for a model that can see pictures. */
  picture?(design: Design): Promise<Buffer | undefined>;
  /** The agent makes its changes here. `changed` is false when it made none, which ends the loop. */
  askAgent(input: { boardId: string; round: number; faults: Finding[]; advice: Finding[]; picture?: Buffer }): Promise<{ changed: boolean }>;
}

export interface LookResult {
  /** clean: no faults. handed-over: faults left after three rounds. no-change: the agent stopped without changing anything. */
  status: 'clean' | 'handed-over' | 'no-change';
  /** How many times the agent was asked. */
  rounds: number;
  faults: Finding[];
  advice: Finding[];
}

export async function lookAndFix(ports: LookPorts, boardId: string): Promise<LookResult> {
  let rounds = 0;
  for (;;) {
    const design = ports.read();
    const boxes = await ports.draw(design);
    const covers = boxes.covers ? { [boxes.board]: boxes.covers } : undefined;
    const findings = checkDesign({ design, measured: [boxes], covers }).filter((f) => f.board === boardId);
    const faults = findings.filter((f) => f.level === 'fault');
    const advice = findings.filter((f) => f.level === 'advice');
    if (faults.length === 0) return { status: 'clean', rounds, faults, advice };
    if (rounds >= MAX_LOOK_ROUNDS) return { status: 'handed-over', rounds, faults, advice };
    rounds += 1;
    const picture = ports.picture ? await ports.picture(design) : undefined;
    const reply = await ports.askAgent({ boardId, round: rounds, faults, advice, picture });
    if (!reply.changed) return { status: 'no-change', rounds, faults, advice };
  }
}
