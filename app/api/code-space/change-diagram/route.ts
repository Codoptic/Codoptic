import { NextResponse } from 'next/server';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import {
  buildChangeGraph,
  isDiagramCodeFile,
  type ChangedFile,
} from '@/lib/code-space/changeDiagram/changeGraph';
import {
  MAX_TEXT_FILE_BYTES,
  isPathInside,
  isSecretFilePath,
  listAllProjectFilesFresh,
  normalizeContextPath,
  safeReadTextFile,
} from '@/lib/code-space/runtime/repoMap';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

/** Caps keep one request bounded: files read from disk, and before-content accepted from the browser. */
const MAX_CHANGES = 200;
const MAX_CANDIDATE_FILES = 5_000;
const MAX_BEFORE_CHARS = 400_000;

const Body = z.object({
  rootPath: z.string().min(1).max(4096),
  changes: z
    .array(
      z.object({
        path: z.string().min(1).max(1024),
        beforeContent: z.string().max(MAX_BEFORE_CHARS),
        deleted: z.boolean().optional(),
      }),
    )
    .max(MAX_CHANGES),
});

/**
 * The before and after diagram of one run's changes (lib/code-space/changeDiagram). Before-content comes from the
 * browser's record of the run's applied changes; after-content is read from the project now, through the same
 * containment and secret rules as every other project read. The check for the API token is done for /api routes in
 * the proxy.
 */
export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

  const guarded = guardPath(parsed.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 });
  const root = guarded.resolved;
  try {
    const stat = await fs.stat(root);
    if (!stat.isDirectory()) return NextResponse.json({ error: 'The project path is not a folder.' }, { status: 400 });
  } catch {
    return NextResponse.json({ error: 'The project path does not exist.' }, { status: 400 });
  }

  let changes: ChangedFile[] = [];
  for (const change of parsed.data.changes) {
    const filePath = normalizeContextPath(change.path);
    if (!isPathInside(root, filePath)) {
      return NextResponse.json({ error: 'A changed file is outside the project.' }, { status: 400 });
    }
    if (isSecretFilePath(filePath)) continue;
    changes.push({ path: filePath, beforeContent: change.beforeContent, deleted: change.deleted });
  }

  try {
    const afterFiles = new Map<string, string>();
    const candidates = (await listAllProjectFilesFresh(root))
      .map(normalizeContextPath)
      .filter((filePath) => isDiagramCodeFile(filePath) && !isSecretFilePath(filePath))
      .slice(0, MAX_CANDIDATE_FILES);
    for (const filePath of new Set([...candidates, ...changes.map((change) => change.path)])) {
      if (!isDiagramCodeFile(filePath)) continue;
      const content = await safeReadTextFile(root, filePath);
      if (content === null || content.length > MAX_TEXT_FILE_BYTES) continue;
      afterFiles.set(filePath, content);
    }
    // Still there but not readable as text (a link, a very large file): it was not removed, so it is left out.
    const unreadable = await Promise.all(
      changes.map((change) => !change.deleted && isDiagramCodeFile(change.path) && !afterFiles.has(change.path) && fs.lstat(path.join(root, change.path)).then(() => true, () => false)),
    );
    changes = changes.filter((_, index) => !unreadable[index]);
    return NextResponse.json(buildChangeGraph({ changes, afterFiles }));
  } catch (error) {
    return publicErrorResponse(error, 'The change diagram could not be built.');
  }
}
