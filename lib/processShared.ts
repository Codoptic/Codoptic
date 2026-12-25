/**
 * State that belongs to the whole server process, such as which runs are live and what waits for an answer.
 *
 * Next.js compiles the start-up hook (instrumentation.ts) apart from the routes, so a plain module-level Map exists twice.
 * A goal that restarted itself, or a scheduled run, then lived in a copy the routes never saw: Stop, steer and approve
 * could not reach it, and a second run could take the same project. State made here has one copy, whoever loads the module.
 */
const SLOT = Symbol.for('codoptic.processShared');
type Holder = { [SLOT]?: Map<string, unknown> };

export function processShared<T>(name: string, create: () => T): T {
  const holder = globalThis as Holder;
  const all = (holder[SLOT] ??= new Map());
  if (!all.has(name)) all.set(name, create());
  return all.get(name) as T;
}
