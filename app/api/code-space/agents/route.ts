import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';
import { agentEditable, resolveAgents, saveCustomAgent, userAgentsRoot } from '@/lib/code-space/runtime/customAgents';
import { currentWorkspaceTrust } from '@/lib/code-space/runtime/instructionLoader';
import { ProjectManager } from '@/lib/code-space/runtime/projectManager';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';

export const runtime = 'nodejs';

const Save = z.object({
  root: z.string().trim().min(1).max(1_000).optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().min(1).max(160),
  brief: z.string().trim().min(1).max(16_000),
  tools: z.array(z.string().trim().min(1).max(64)).max(64).optional(),
  origin: z.enum(['project', 'user']).optional().default('user'),
});

async function projectRootOf(root: string, projectId: string): Promise<{ root: string } | { error: Response }> {
  if (root) {
    const guarded = guardPath(root);
    if (!guarded.ok) return { error: NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 }) };
    return { root: guarded.resolved };
  }
  if (!projectId) return { root: '' };
  const found = (await new ProjectManager().getProject(projectId))?.rootPath;
  if (!found) return { error: NextResponse.json({ error: 'Open a project first.' }, { status: 400 }) };
  return { root: found };
}

/** Named helpers this project and this computer can start. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const located = await projectRootOf(url.searchParams.get('root') ?? '', url.searchParams.get('projectId') ?? '');
  if ('error' in located) return located.error;
  const projectRoot = located.root;
  const trusted = projectRoot ? await currentWorkspaceTrust(projectRoot) : false;
  try {
    const listed = await resolveAgents({ projectRoot: projectRoot || userAgentsRoot(), projectTrusted: trusted, userRoot: userAgentsRoot() });
    return NextResponse.json({
      agents: listed.agents.map((agent) => ({ name: agent.name, origin: agent.origin, description: agent.description, tools: agent.tools, brief: agent.brief, editable: agentEditable(agent.path) })),
      findings: listed.findings,
      projectTrusted: trusted,
    });
  } catch (error) {
    return NextResponse.json({ error: toPublicError(error, 'Could not list the helpers.').message }, { status: 500 });
  }
}

/** Writes a named helper the person can start. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Save.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Name the helper, what it is for, and its instructions.' }, { status: 400 });
  let projectRoot: string | undefined;
  if (parsed.data.origin === 'project') {
    const located = await projectRootOf(parsed.data.root ?? '', parsed.data.projectId ?? '');
    if ('error' in located) return located.error;
    if (!located.root) return NextResponse.json({ error: 'Open a project first.' }, { status: 400 });
    if (!(await currentWorkspaceTrust(located.root))) return NextResponse.json({ error: 'Trust this folder before saving a helper in the project.' }, { status: 400 });
    projectRoot = located.root;
  }
  const saved = await saveCustomAgent({ ...parsed.data, projectRoot, userRoot: userAgentsRoot() });
  if (!saved.ok) return NextResponse.json({ error: saved.reason }, { status: 400 });
  return NextResponse.json({ ok: true, path: saved.path });
}
