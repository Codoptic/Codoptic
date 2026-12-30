import { promises as fs } from 'node:fs';
import path from 'node:path';
import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { listLedger } from '@/lib/code-space/runtime/delivery/ledger';
import { listDeliveryProjects } from '@/lib/code-space/runtime/delivery/projects';
import { patchDeliverySettings } from '@/lib/code-space/runtime/delivery/settings';
import { lineFor, orderLines } from '@/lib/code-space/runtime/delivery/view';
import { githubStatus } from '@/lib/code-space/runtime/delivery/ghStatus';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/** Every project with "Start work from issues" set up, and each one's lines (one per issue, needs-you first). */
export async function GET() {
  const projects = await listDeliveryProjects();
  const views = await Promise.all(
    projects.map(async (file) => ({
      projectRoot: file.projectRoot,
      projectName: file.projectName,
      settings: file.settings,
      lines: orderLines((await listLedger(file.projectRoot)).sort((a, b) => b.startedAt - a.startedAt).map(lineFor)),
    })),
  );
  return Response.json({ projects: views, github: await githubStatus() });
}

/** Turns the feature on or off for a project, or changes its label or its open setting. Only the fields sent change. */
export async function POST(req: Request) {
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const body = (read.value ?? {}) as Record<string, unknown>;
  const projectRoot = typeof body.projectRoot === 'string' ? body.projectRoot : '';
  if (!path.isAbsolute(projectRoot)) return Response.json({ error: 'Choose a project first.' }, { status: 400 });
  const isFolder = await fs.stat(projectRoot).then((stat) => stat.isDirectory(), () => false);
  if (!isFolder) return Response.json({ error: 'That project folder is not on this Mac any more.' }, { status: 404 });
  const { projectRoot: _root, projectName: _name, ...settings } = body;
  // Nothing is switched on until gh can be used: the page says what to do, and the server refuses too.
  if (settings.enabled === true) {
    const status = await githubStatus();
    if (!status.ready) return Response.json({ error: `${status.title}. ${status.how}` }, { status: 409 });
  }
  const name = typeof body.projectName === 'string' ? body.projectName : path.basename(projectRoot);
  const saved = await patchDeliverySettings(projectRoot, name, settings);
  if (!saved.ok) return Response.json({ error: saved.error }, { status: 400 });
  return Response.json({ settings: saved.file.settings });
}
