import { countChanges, unifiedDiff } from '@/lib/code-space/lineDiff';
import { getEventStore } from '@/lib/code-space/runtime';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { loadPendingValidation } from '@/lib/code-space/runtime/pendingValidation';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import type { ChangedFile } from '@/lib/remote/types';
import { redactSecretText } from '@/lib/security/secrets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const FILES = 100;
const DIFF_CHARS = 60_000;

/** What a run changed, file by file: from before its first edit to after its last. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const runId = decodeURIComponent((await params).runId);
  const files = new Map<string, { before: string; after: string; deleted?: boolean }>();
  const waiting = await loadPendingValidation(runId).catch(() => null);
  if (waiting) for (const file of waiting.files) files.set(file.path, { before: file.beforeContent, after: file.afterContent });
  else
    for (const event of await getEventStore().list(runId)) {
      const shown = event.type === 'page.event' ? (event.payload as AgentSSEEvent) : null;
      if (shown?.type !== 'file_applied') continue;
      files.set(shown.filePath, { before: files.get(shown.filePath)?.before ?? shown.beforeContent, after: shown.afterContent, deleted: shown.deleted });
    }
  const changed: ChangedFile[] = [...files].slice(0, FILES).map(([path, { before, after, deleted }]) => {
    const diff = redactSecretText(unifiedDiff(path, before, after));
    const { additions, deletions } = countChanges(diff);
    return { path, added: additions, removed: deletions, diff: diff.slice(0, DIFF_CHARS), ...(deleted ? { deleted } : {}), ...(diff.length > DIFF_CHARS ? { cut: true } : {}) };
  });
  return Response.json({ files: changed, waiting: waiting !== null, more: Math.max(0, files.size - FILES) });
}
