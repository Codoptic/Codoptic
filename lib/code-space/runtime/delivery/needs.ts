import type { NeedItem } from '@/lib/needsYou/types';
import { listLedger } from './ledger';
import { listDeliveryProjects } from './projects';

/**
 * The Needs you items of "Start work from issues": a ready change to open (for review or as a draft), a break on main from
 * someone else's commit to start a fix for, and a fix that failed to start. Each carries its answers, so the panel can act
 * on them in place (see app/api/needs-you/delivery).
 */
export async function deliveryNeeds(): Promise<NeedItem[]> {
  const out: NeedItem[] = [];
  for (const file of await listDeliveryProjects()) {
    for (const entry of await listLedger(file.projectRoot)) {
      const base = { since: entry.updatedAt, at: entry.updatedAt, href: '/runs#issues', ...(entry.runId ? { runId: entry.runId } : {}), dismissable: false };
      if (entry.state === 'ready') {
        out.push({ id: `delivery-ready:${entry.key}`, group: 'ready', kind: 'delivery_ready', who: `Issues in ${file.projectName}`, what: `${entry.title} is ready. Open it for review, or as a draft.`, answers: { projectRoot: file.projectRoot, key: entry.key, choices: ['review', 'draft'] }, ...base });
      } else if (entry.kind === 'break' && entry.state === 'broken' && !entry.fixKey) {
        out.push({ id: `delivery-break:${entry.key}`, group: 'waiting', kind: 'delivery_break', who: `Main in ${file.projectName}`, what: entry.reason, answers: { projectRoot: file.projectRoot, key: entry.key, choices: ['fix'] }, ...base });
      } else if (entry.kind === 'repair' && entry.state === 'failed') {
        out.push({ id: `delivery-failed:${entry.key}`, group: 'waiting', kind: 'delivery_break', who: `Fix for main in ${file.projectName}`, what: `The fix did not start. ${entry.reason}`, answers: { projectRoot: file.projectRoot, key: entry.key, choices: ['fix'] }, ...base });
      }
    }
  }
  return out;
}
