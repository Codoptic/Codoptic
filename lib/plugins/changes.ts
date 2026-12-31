/**
 * A count of the Plugins page's actions. Anything that keeps a list of the apps (Tic's tool list, for one) compares it, and drops its
 * list when it has moved. Kept in memory: a restart starts a new list anyway.
 */
let version = 0;

export const pluginsVersion = (): number => version;

export function notePluginsChanged(): void {
  version += 1;
}
