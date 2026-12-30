import type { NeedItem } from '@/lib/needsYou/types';
import { listLedger } from './ledger';
import { listDeliveryProjects } from './projects';

/**
 * The Needs you items of "Start work from issues": a ready change waiting for a yes, and a break on main from someone else's
 * commit waiting for a choice. Both link to the Issues tab, where the yes and the fix button are.
 */
export async function deliveryNeeds(): Promise<NeedItem[]> {
  const out: NeedItem[] = [];
  for (const file of await listDeliveryProjects()) {
    for (const entry of await listLedger(file.projectRoot)) {
      if (entry.state === 'ready') {
        out.push({ id: `delivery-ready:${entry.key}`, group: 'ready', kind: 'delivery_ready', who: `Issues in ${file.projectName}`, what: `${entry.title}: ready. Say yes on the Issues tab to open the pull request.`, since: entry.updatedAt, at: entry.updatedAt, href: '/runs#issues', ...(entry.runId ? { runId: entry.runId } : {}), dismissable: false });
      } else if (entry.kind === 'break' && entry.state === 'broken') {
        out.push({ id: `delivery-break:${entry.key}`, group: 'waiting', kind: 'delivery_break', who: `Main in ${file.projectName}`, what: `${entry.reason} Start a fix on the Issues tab.`, since: entry.updatedAt, at: entry.updatedAt, href: '/runs#issues', ...(entry.runId ? { runId: entry.runId } : {}), dismissable: false });
      }
    }
  }
  return out;
}
