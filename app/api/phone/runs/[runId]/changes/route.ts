import { countChanges, unifiedDiff } from '@/lib/code-space/lineDiff';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { changesOf, standing } from '@/lib/remote/changes';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { isLive } from '@/lib/remote/inbox';
import type { ChangedFile, ChangesView } from '@/lib/remote/types';
import { redactSecretText } from '@/lib/security/secrets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const FILES = 100;
const DIFF_CHARS = 60_000;

export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const runId = decodeURIComponent((await params).runId);
  const [{ files, waiting }, run] = await Promise.all([changesOf(runId), readRunRecord(runId, isLive)]);
  const shown = await Promise.all([...files].slice(0, FILES).map(async ([path, change]): Promise<ChangedFile> => {
    const diff = redactSecretText(unifiedDiff(path, change.before, change.deleted ? '' : change.after));
    const { additions, deletions } = countChanges(diff);
    return {
      path, added: additions, removed: deletions, diff: diff.slice(0, DIFF_CHARS),
      ...(change.deleted ? { deleted: true } : {}),
      ...(diff.length > DIFF_CHARS ? { cut: true } : {}),
      ...(run && !waiting ? { now: await standing(run.projectRoot, path, change) } : {}),
    };
  }));
  return Response.json({ files: shown, waiting, more: Math.max(0, files.size - FILES) } satisfies ChangesView);
}
