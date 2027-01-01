/**
 * Looks at a goal's run every `unit` (a minute, in production) while its agent keeps working. When the run has changed, and
 * `everyUnits` have passed since the last check (or `soonUnits` when two or more requirements moved), it starts `check` in the
 * background. It never waits for the agent and never stops it; `stop` ends the watch and cancels a check still going.
 */

/** How the run stands: `mark` changes with any work, `shape` with the requirements shown or found. */
export interface LookAtRun {
  mark: string;
  shape: number;
}

export const MID_CHECK_EVERY_MIN = 30;
export const MID_CHECK_SOON_MIN = 5;

export interface MidRunWatchInput {
  /** One minute in production; a smaller unit in tests. */
  unit: number;
  /** The run as it stood when the watch started: nothing is checked until it changes. */
  start: LookAtRun;
  look: () => Promise<LookAtRun>;
  /** Called every unit with the latest look, for quiet notes that do not need a check (time left, nothing moving). */
  tick?: (look: LookAtRun) => Promise<void>;
  check: (signal: AbortSignal) => Promise<void>;
  /** True while the agent's own command is running: a check waits for it (W1 review 5). */
  busy?: () => boolean;
  everyUnits?: number;
  soonUnits?: number;
}

export interface MidRunWatch {
  /** Checks started so far. */
  checks(): number;
  /** Ends the watch, cancels a check that is still going, and returns once it has ended. */
  stop(): Promise<void>;
}

export function startMidRunWatch(input: MidRunWatchInput): MidRunWatch {
  const everyUnits = input.everyUnits ?? MID_CHECK_EVERY_MIN;
  const soonUnits = input.soonUnits ?? MID_CHECK_SOON_MIN;
  const controller = new AbortController();
  let markAtCheck = input.start.mark;
  let shapeAtCheck = input.start.shape;
  let checkedAt = Date.now();
  let count = 0;
  let inFlight: Promise<void> | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const beat = async (): Promise<void> => {
    timer = undefined;
    if (stopped) return;
    try {
      const look = await input.look();
      if (stopped) return;
      await input.tick?.(look);
      if (!inFlight && !stopped && !input.busy?.()) {
        const elapsed = (Date.now() - checkedAt) / input.unit;
        const moved = Math.abs(look.shape - shapeAtCheck);
        const due = elapsed >= everyUnits || (moved >= 2 && elapsed >= soonUnits);
        if (look.mark !== markAtCheck && due) {
          markAtCheck = look.mark;
          shapeAtCheck = look.shape;
          checkedAt = Date.now();
          count += 1;
          inFlight = input.check(controller.signal).catch(() => undefined).finally(() => {
            inFlight = undefined;
          });
        }
      }
    } catch {
      // A watch never breaks the run it watches: the next unit looks again.
    }
    if (!stopped) timer = setTimeout(() => void beat(), input.unit);
  };
  timer = setTimeout(() => void beat(), input.unit);

  return {
    checks: () => count,
    stop: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      controller.abort();
      const pending = inFlight;
      await pending;
    },
  };
}
