import type { CodeAgentContext } from '../toolExecutor';
import { listRepositoryFiles } from '../repoMap';
import { checkableFiles, requestText } from './round';
import { namesOffered, prepareCheck, type Ask, type Prepared } from './tester';

/** Turns the names have to stay the same before a list is made for them: a module written piece by piece offers others each turn. */
const STEADY_TURNS = 2;
/** Most lists in one run. */
const MOST_LISTS = 3;

type Ctx = Pick<CodeAgentContext, 'root' | 'ledger' | 'personSaid' | 'agreedPoints' | 'independent'>;

/** Prepares the independent check of a run while its author is still at work (see prepareCheck). */
export class CheckAhead {
  private seen = '';
  private steady = 0;
  private lists = 0;
  private made?: { names: string; stop: AbortController; result: Promise<Prepared | null> };

  constructor(private readonly ctx: Ctx, private readonly input: Ask & { prompt: string; prepare?: typeof prepareCheck }) {}

  /** After each turn of the author: begins once the changed files offer the same names for a while. It only saves time, so it never fails the run. */
  async look(): Promise<void> {
    await this.begin().catch(() => undefined);
  }

  private async begin(): Promise<void> {
    const { ctx, input } = this;
    // A goal has agreed its points already, and a later round has its own.
    if (ctx.agreedPoints?.length || ctx.independent || input.signal?.aborted) return;
    const changed = checkableFiles(ctx.ledger);
    const names = changed.length ? await namesOffered(ctx.root, changed) : '';
    this.steady = names === this.seen ? this.steady + 1 : 0;
    this.seen = names;
    if (!names || this.steady < STEADY_TURNS || this.made?.names === names || this.lists >= MOST_LISTS) return;
    this.lists += 1;
    this.stop();
    const stop = new AbortController();
    const signal = input.signal ? AbortSignal.any([input.signal, stop.signal]) : stop.signal;
    const result = listRepositoryFiles(ctx.root).then((projectFiles) => (input.prepare ?? prepareCheck)({
      session: input.session,
      signal,
      root: ctx.root,
      request: requestText(input.prompt, ctx.personSaid),
      changed,
      written: new Set(Array.from(ctx.ledger.keys(), (file) => file.split('\\').join('/'))),
      projectFiles,
      before: (file) => {
        const entry = ctx.ledger.get(file);
        return entry && (entry.existedBefore ? entry.beforeContent : null);
      },
    // Not ready, or failed: the check then makes its own list, as before.
    })).catch(() => null);
    this.made = { names, stop, result };
  }

  /** What was prepared, when it is for these names. Waits for one that is on its way. */
  async take(names: string): Promise<Prepared | null> {
    if (this.made?.names === names) return this.made.result;
    this.stop();
    return null;
  }

  stop(): void {
    this.made?.stop.abort();
    this.made = undefined;
  }
}
