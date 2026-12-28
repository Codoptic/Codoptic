import { z } from 'zod';
import { agentEditable, resolveAgents, saveCustomAgent, userAgentsRoot } from '@/lib/code-space/runtime/customAgents';
import { currentWorkspaceTrust } from '@/lib/code-space/runtime/instructionLoader';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { projectOf } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Save = z.object({
  projectId: z.string().trim().min(1).max(200).optional(),
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().min(1).max(160),
  brief: z.string().trim().min(1).max(16_000),
  tools: z.array(z.string().trim().min(1).max(64)).max(64).optional(),
  origin: z.enum(['project', 'user']).optional().default('user'),
});

/** Named helpers this phone's project and this computer can start. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const projectId = new URL(req.url).searchParams.get('projectId') ?? '';
  const project = projectId ? await projectOf(projectId) : null;
  if (projectId && !project) return Response.json({ error: 'That project is no longer on this Mac.' }, { status: 404 });
  const projectRoot = project?.root ?? '';
  const trusted = projectRoot ? await currentWorkspaceTrust(projectRoot) : false;
  try {
    const listed = await resolveAgents({ projectRoot: projectRoot || userAgentsRoot(), projectTrusted: trusted, userRoot: userAgentsRoot() });
    return Response.json({
      agents: listed.agents.map((agent) => ({ name: agent.name, origin: agent.origin, description: agent.description, tools: agent.tools, brief: agent.brief, editable: agentEditable(agent.path) })),
      findings: listed.findings,
      projectTrusted: trusted,
    });
  } catch {
    return Response.json({ error: 'Could not list the helpers.' }, { status: 500 });
  }
}

/** Writes a named helper. The phone never sees the file path. */
export async function POST(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Save.safeParse(read.value ?? {});
  if (!parsed.success) return Response.json({ error: 'Name the helper, what it is for, and its instructions.' }, { status: 400 });
  let projectRoot: string | undefined;
  if (parsed.data.origin === 'project') {
    const project = parsed.data.projectId ? await projectOf(parsed.data.projectId) : null;
    if (!project) return Response.json({ error: 'Open a project first.' }, { status: 400 });
    if (!(await currentWorkspaceTrust(project.root))) return Response.json({ error: 'Trust this folder before saving a helper in the project.' }, { status: 400 });
    projectRoot = project.root;
  }
  const saved = await saveCustomAgent({ ...parsed.data, projectRoot, userRoot: userAgentsRoot() });
  if (!saved.ok) return Response.json({ error: saved.reason }, { status: 400 });
  return Response.json({ ok: true });
}
