import { processShared } from '@/lib/processShared';
import { getRunAbortSignal } from '@/lib/code-space/runtime/runAbortRegistry';
import type { ControlMode, Doing, Frame, PageBox, PersonInput, ScreenMessage, ScreenState, SourceView } from './types';

/**
 * What a run has on screen, for the person watching. Pictures are asked for only while somebody watches, are passed on and
 * forgotten: none is stored, logged or put in the run's events. The same place decides whose turn it is on the page.
 */
export interface Source extends SourceView {
  /** Starts sending pictures; the result stops it. `onGone` says they ended by themselves. */
  watch?: (onFrame: (frame: Frame) => void, onGone: () => void, onBox?: (box: PageBox | null) => void) => Promise<() => void | Promise<void>>;
  /** `together` when the agent may be typing elsewhere on the same page. */
  input?: (input: PersonInput, together: boolean) => Promise<void>;
  reveal?: () => Promise<void>;
}

interface Screen {
  sources: Map<string, Source>;
  current: string | null;
  mode: ControlMode;
  doing: Doing | null;
  waiting: number;
  /** When the person last did something on the page, and whether the agent has been told. */
  personAt: number;
  personUsed: boolean;
  viewers: Set<(message: ScreenMessage) => void>;
  casting: { id: string; stop: Promise<(() => void | Promise<void>) | null> } | null;
  /** Resolves when the last pictures have really stopped: a late stop would otherwise end the next start. */
  stopped: Promise<unknown>;
  /** The button the person is holding, and where. */
  held: { source: string; x: number; y: number; button?: 'left' | 'right' } | null;
  last: { source: string; frame: Frame } | null;
  turn: Set<() => void>;
  announced: boolean;
  box: PageBox | null;
  need: { words: string; done: () => void; skip: () => void } | null;
}

const screens = processShared('liveView.screens', () => new Map<string, Screen>());
const screenOf = (runId: string): Screen => {
  let screen = screens.get(runId);
  if (!screen) screens.set(runId, (screen = { sources: new Map(), current: null, mode: 'agent', doing: null, waiting: 0, personAt: 0, personUsed: false, viewers: new Set(), casting: null, stopped: Promise.resolve(), held: null, last: null, turn: new Set(), announced: false, box: null, need: null }));
  return screen;
};

/** With both at work, the agent lets the person finish what they are doing before it acts, but not for ever. */
const PERSON_PAUSE_MS = 1_200;
const PERSON_PAUSE_MOST_MS = 10_000;

export function screenState(runId: string): ScreenState {
  const screen = screens.get(runId);
  if (!screen) return { sources: [], current: null, mode: 'agent', doing: null, waiting: false };
  return {
    sources: [...screen.sources.values()].map(({ id, kind, where, title, url, usable, revealable, note }) => ({ id, kind, where, title, url, usable, revealable, ...(note ? { note } : {}) })),
    current: screen.current,
    mode: screen.mode,
    doing: screen.doing,
    waiting: screen.waiting > 0 || screen.need !== null,
    ...(screen.box ? { box: screen.box } : {}),
    ...(screen.need ? { need: screen.need.words } : {}),
  };
}

const say = (screen: Screen, message: ScreenMessage) => {
  for (const viewer of [...screen.viewers]) viewer(message);
};
const sayState = (runId: string) => {
  const screen = screens.get(runId);
  if (screen) say(screen, { type: 'state', state: screenState(runId) });
};

/** Pictures come from the source on show, and only while somebody looks. */
function aim(screen: Screen): void {
  const wanted = screen.viewers.size ? screen.current : null;
  if ((screen.casting?.id ?? null) === wanted) return;
  const before = screen.casting;
  if (before) screen.stopped = before.stop.then((stop) => stop?.()).catch(() => undefined);
  screen.casting = null;
  screen.box = null;
  const source = wanted ? screen.sources.get(wanted) : undefined;
  if (!source?.watch) return;
  const mine = { id: source.id, stop: Promise.resolve<(() => void | Promise<void>) | null>(null) };
  const { watch } = source;
  const gone = () => { if (screen.casting === mine) screen.casting = null; };
  mine.stop = screen.stopped.then(() => (screen.casting === mine ? watch((frame) => {
    if (screen.casting !== mine) return;
    screen.last = { source: source.id, frame };
    say(screen, { type: 'frame', source: source.id, frame });
  }, gone, (box) => {
    if (screen.casting !== mine) return;
    screen.box = box;
    for (const [runId, one] of screens) if (one === screen) sayState(runId);
  }) : null)).catch(() => {
    // Not possible just now, such as a tab that is closing: the next thing the agent does tries again.
    gone();
    return null;
  });
  screen.casting = mine;
}

/** Puts something on the screen, or brings what is known of it up to date. The latest the agent uses is the one shown. True the first time in a run. */
export function showSource(runId: string, source: Source): boolean {
  const screen = screenOf(runId);
  const known = screen.sources.get(source.id);
  screen.sources.set(source.id, { ...known, ...source });
  // While the person has it, what they look at does not change under their hands.
  if (screen.mode === 'agent' || !screen.current) screen.current = source.id;
  aim(screen);
  sayState(runId);
  const first = !screen.announced;
  screen.announced = true;
  return first;
}

export function dropSource(runId: string, id: string): void {
  const screen = screens.get(runId);
  if (!screen?.sources.delete(id)) return;
  if (screen.current === id) {
    screen.current = [...screen.sources.keys()].at(-1) ?? null;
    // What the person was using is gone, so there is nothing left for the agent to wait for.
    screen.need?.skip();
    screen.need = null;
    if (screen.mode !== 'agent') setMode(runId, 'agent');
  }
  aim(screen);
  sayState(runId);
}

export function sayDoing(runId: string, doing: Doing | null): void {
  const screen = screens.get(runId);
  if (!screen) return;
  screen.doing = doing;
  sayState(runId);
}

export function pickSource(runId: string, id: string): boolean {
  const screen = screens.get(runId);
  if (!screen?.sources.has(id)) return false;
  screen.current = id;
  aim(screen);
  sayState(runId);
  return true;
}

/** Puts the page in the person's hands for something only they can do. Handing it back says it is done. The result takes the request down. */
export function askPerson(runId: string, words: string, done: () => void, skip: () => void): () => void {
  const screen = screenOf(runId);
  const mine = { words, done, skip };
  screen.need = mine;
  screen.mode = 'person';
  sayState(runId);
  return () => {
    if (screen.need !== mine) return;
    screen.need = null;
    setMode(runId, 'agent');
    sayState(runId);
  };
}

export function skipNeed(runId: string): boolean {
  const need = screens.get(runId)?.need;
  need?.skip();
  return Boolean(need);
}

export function setMode(runId: string, mode: ControlMode): void {
  const screen = screens.get(runId);
  if (!screen || screen.mode === mode) return;
  // Handed back: whoever asked hears it, and takes the request down.
  if (mode === 'agent' && screen.need) return screen.need.done();
  screen.mode = mode;
  if (mode === 'person') screen.personUsed = true;
  else {
    const go = () => { if (screen.mode !== 'person') for (const next of [...screen.turn]) next(); };
    // A button still held down would turn the agent's next move into a drag.
    const { held } = screen;
    screen.held = null;
    const letGo = held && screen.sources.get(held.source)?.input?.({ kind: 'up', x: held.x, y: held.y, button: held.button }, false);
    if (letGo) void letGo.catch(() => undefined).then(go);
    else go();
  }
  sayState(runId);
}

export async function personInput(runId: string, input: PersonInput): Promise<string | null> {
  const screen = screens.get(runId);
  const source = screen?.current ? screen.sources.get(screen.current) : undefined;
  if (!screen || !source) return 'Nothing is on screen any more.';
  if (!source.input) return 'This can only be watched from here.';
  if (screen.mode === 'agent') return 'Take over first, or choose Together.';
  if (input.kind === 'answer') screen.box = null;
  if (input.kind !== 'move') {
    screen.personAt = Date.now();
    screen.personUsed = true;
  }
  if (input.kind === 'down') screen.held = { source: source.id, x: input.x, y: input.y, button: input.button };
  else if (input.kind === 'up') screen.held = null;
  await source.input(input, screen.mode === 'together');
  return null;
}

export async function reveal(runId: string): Promise<void> {
  const screen = screens.get(runId);
  await (screen?.current ? screen.sources.get(screen.current)?.reveal?.() : undefined);
}

/** Called before the agent acts on a page. Resolves when it is its turn. */
export async function agentTurn(runId: string, signal: AbortSignal | undefined = getRunAbortSignal(runId)): Promise<void> {
  const screen = screens.get(runId);
  if (!screen) return;
  if (screen.mode === 'person') {
    screen.waiting += 1;
    sayState(runId);
    try {
      await new Promise<void>((resolve, reject) => {
        const stop = () => { screen.turn.delete(go); reject(new DOMException('Aborted', 'AbortError')); };
        const go = () => { screen.turn.delete(go); signal?.removeEventListener('abort', stop); resolve(); };
        if (signal?.aborted) return stop();
        signal?.addEventListener('abort', stop, { once: true });
        screen.turn.add(go);
      });
    } finally {
      screen.waiting -= 1;
      sayState(runId);
    }
  }
  const until = Date.now() + PERSON_PAUSE_MOST_MS;
  while (screen.mode === 'together' && Date.now() - screen.personAt < PERSON_PAUSE_MS && Date.now() < until) {
    signal?.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

/** Whether the person used the page since the agent last asked, said once. What they did is not known here, let alone told. */
export function personWasHere(runId: string): boolean {
  const screen = screens.get(runId);
  if (!screen?.personUsed || screen.mode === 'person') return false;
  screen.personUsed = false;
  return true;
}

export function watchScreen(runId: string, viewer: (message: ScreenMessage) => void): () => void {
  const screen = screenOf(runId);
  screen.viewers.add(viewer);
  viewer({ type: 'state', state: screenState(runId) });
  // A page that is not changing sends no new picture, so the last one is shown at once.
  if (screen.last && screen.last.source === screen.current) viewer({ type: 'frame', ...screen.last });
  aim(screen);
  return () => {
    screen.viewers.delete(viewer);
    if (!screen.viewers.size) screen.last = null;
    // Nobody is left who could hand it back.
    if (!screen.viewers.size && screen.mode !== 'agent') setTimeout(() => { if (!screen.viewers.size && !screen.need && screen.mode !== 'agent') setMode(runId, 'agent'); }, LEFT_MS).unref?.();
    aim(screen);
    if (!screen.viewers.size && !screen.sources.size) screens.delete(runId);
  };
}
/** Long enough to reload the page without losing the wheel. */
const LEFT_MS = 60_000;

export function screenEnded(runId: string): void {
  const screen = screens.get(runId);
  if (!screen) return;
  screen.need = null;
  setMode(runId, 'agent');
  screen.sources.clear();
  screen.current = null;
  screen.doing = null;
  aim(screen);
  say(screen, { type: 'ended' });
  screens.delete(runId);
}
