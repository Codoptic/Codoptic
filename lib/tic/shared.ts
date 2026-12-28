/**
 * One value per process for state that both the start-up code and the request code touch. Next.js builds those separately, so each
 * gets its own copy of a module; a plain module-level Map would then be two Maps: two queues writing one file, two readers of one
 * bot, and a status that says "stopped" for something running.
 */
export function shared<T>(key: string, make: () => T): T {
  const all = ((globalThis as { __codopticTic?: Map<string, unknown> }).__codopticTic ??= new Map<string, unknown>());
  if (!all.has(key)) all.set(key, make());
  return all.get(key) as T;
}
