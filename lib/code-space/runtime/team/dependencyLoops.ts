/**
 * The loops in a set of "waits for" links. `edges` maps an item to the items it waits for; a link to an item that is not in the
 * map is not a loop and is left to the caller. Each loop is named in order, closed on its first item: "A -> B -> A".
 */
export function dependencyLoops(edges: ReadonlyMap<string, readonly string[]>): string[] {
  const state = new Map<string, 'open' | 'done'>();
  const loops = new Set<string>();
  const visit = (id: string, path: string[]) => {
    state.set(id, 'open');
    for (const dependency of edges.get(id) ?? []) {
      if (!edges.has(dependency)) continue;
      if (state.get(dependency) === 'open') {
        loops.add([...path.slice(path.indexOf(dependency)), id, dependency].join(' -> '));
      } else if (!state.has(dependency)) {
        visit(dependency, [...path, id]);
      }
    }
    state.set(id, 'done');
  };
  for (const id of edges.keys()) if (!state.has(id)) visit(id, []);
  return [...loops];
}
