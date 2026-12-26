import { promises as fs } from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { getEventStore } from '@/lib/code-space/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The run folder name the runtime writes under: the same sanitising as browserController and artifacts. */
function safeRunFolder(runId: string): string {
  return runId.replace(/[^a-zA-Z0-9_.-]+/g, '-');
}

/**
 * The PNG a screenshot artifact points at, if the path is one the runtime wrote for this run: the artifact's own file
 * sits in runs/<run>/artifacts and the picture in runs/<run>/browser. Anything else is refused, so the route cannot be
 * pointed at another file even if an event names one.
 */
async function recordedPicturePath(runId: string, artifactFile: string): Promise<string | null> {
  const folder = safeRunFolder(runId);
  const artifactDir = path.dirname(path.resolve(artifactFile));
  if (path.basename(artifactDir) !== 'artifacts' || path.basename(path.dirname(artifactDir)) !== folder) return null;
  const runDir = path.dirname(artifactDir);
  let pointer: string;
  try {
    pointer = (await fs.readFile(artifactFile, 'utf8')).trim();
  } catch {
    return null;
  }
  const picture = path.resolve(pointer);
  const expectedDir = path.join(runDir, 'browser');
  if (path.dirname(picture) !== expectedDir || !TYPES[path.extname(picture).toLowerCase()]) return null;
  return picture;
}

/** Page tests save PNG; the person's own browser and Mac apps give JPEG. */
const TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg' };

export async function GET(_req: Request, { params: paramsPromise }: { params: Promise<{ runId: string; artifactId: string }> }) {
  const { runId, artifactId } = await paramsPromise;
  const events = await getEventStore().list(runId, 0);
  // Only a screenshot the run itself recorded is served: its event names the artifact, and the artifact names the file.
  const recorded = events.find((event) => {
    if (event.type !== 'browser.screenshot.created') return false;
    const artifact = (event.payload as { artifact?: { artifactId?: unknown } } | null)?.artifact;
    return artifact?.artifactId === artifactId;
  });
  if (!recorded) return NextResponse.json({ error: 'Screenshot not found for this run.' }, { status: 404 });
  const artifact = (recorded.payload as { artifact: { path: string } }).artifact;
  const picture = await recordedPicturePath(runId, artifact.path);
  if (!picture) return NextResponse.json({ error: 'Screenshot not found for this run.' }, { status: 404 });
  try {
    const body = await fs.readFile(picture);
    return new NextResponse(body, {
      status: 200,
      headers: {
        'Content-Type': TYPES[path.extname(picture).toLowerCase()]!,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  } catch {
    return NextResponse.json({ error: 'Screenshot not found for this run.' }, { status: 404 });
  }
}
