/**
 * Tic's port to the Plugins service: the one place Tic reaches the connected apps. The service and its files load on first use, so
 * Tic's start-up reads nothing. Tic reads the page's view and each tool's permission; it never changes the page.
 */
import type { AppsPort } from './apps';

export function ticAppsPort(): AppsPort {
  return {
    pluginsView: async () => (await import('@/lib/plugins/service')).pluginsView(),
    /** Tic does not change connections, permissions or turns; only the Plugins page does. */
    act: async () => ({ ok: false, says: 'Tic does not change the Plugins page. Change it there.' }),
    permissionFor: async (serverId, tool) => {
      const permissions = await import('@/lib/plugins/permissions');
      const answer = await permissions.permissionFor(serverId, tool);
      // A person who turned Tic off for an app is never given a tool of it, even one that was offered before.
      const perms = await permissions.readPermissions();
      return permissions.agentsOf(perms, serverId).tic ? answer : { ...answer, permission: 'block' };
    },
  };
}
