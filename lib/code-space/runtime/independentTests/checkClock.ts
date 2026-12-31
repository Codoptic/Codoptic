/**
 * How the time of one independent check went, in small numbers only: no prompts and no words of the request. It is reported in the
 * review's own event, so a slow check can be told apart by its phase (30 s of listing, or 3 minutes of probing).
 *
 * `listing` and `probing` are wall time of the whole phase. `reading` is the time of its model calls added together, since readings
 * run side by side and their wall time cannot be told apart from probing. `calls` and `longest` are per phase, in ms for `longest`.
 */
export type Phase = 'listing' | 'probing' | 'reading';

export interface PhaseTiming {
  ms: number;
  calls: number;
  longest: number;
}

const blank = (): PhaseTiming => ({ ms: 0, calls: 0, longest: 0 });

export class CheckClock {
  private readonly phases: Record<Phase, PhaseTiming> = { listing: blank(), probing: blank(), reading: blank() };

  /** One model call in a phase: counted, and its time kept. */
  async call<T>(phase: Phase, work: () => Promise<T>): Promise<T> {
    const began = Date.now();
    try {
      return await work();
    } finally {
      const took = Date.now() - began;
      const timing = this.phases[phase];
      timing.calls += 1;
      timing.longest = Math.max(timing.longest, took);
      if (phase === 'reading') timing.ms += took;
    }
  }

  /** The wall time of a whole phase. Its calls are counted by `call`. */
  async span<T>(phase: Exclude<Phase, 'reading'>, work: () => Promise<T>): Promise<T> {
    const began = Date.now();
    try {
      return await work();
    } finally {
      this.phases[phase].ms += Date.now() - began;
    }
  }

  report(): Record<Phase, PhaseTiming> {
    return {
      listing: { ...this.phases.listing },
      probing: { ...this.phases.probing },
      reading: { ...this.phases.reading },
    };
  }
}

/** Runs a model call counted in a phase, when there is a clock to count it in. */
export const counted = <T>(clock: CheckClock | undefined, phase: Phase, work: () => Promise<T>): Promise<T> => (clock ? clock.call(phase, work) : work());

/** Runs a whole phase timed, when there is a clock to time it in. */
export const timed = <T>(clock: CheckClock | undefined, phase: Exclude<Phase, 'reading'>, work: () => Promise<T>): Promise<T> => (clock ? clock.span(phase, work) : work());
