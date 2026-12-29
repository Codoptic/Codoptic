import { commandsForProject } from '@/lib/code-space/runtime/projectCommands';
import { serverResourcesForProject } from '@/lib/code-space/runtime/mcp/serverPrompts';
import { projectOf } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What / and @ can call in one of the phone's projects besides its files: commands, skills, and approved tool servers' resources. No server is started. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const id = new URL(req.url).searchParams.get('project') ?? '';
  const project = await projectOf(id);
  if (!project) return Response.json({ error: { message: 'That project is no longer on this Mac.' } }, { status: 404 });
  const [{ commands }, resources] = await Promise.all([
    commandsForProject(project.root),
    // The commands are still an answer when the servers' list cannot be read.
    serverResourcesForProject(project.root).catch(() => []),
  ]);
  return Response.json({ resources, commands: commands.map(({ name, description, argumentHint }) => ({ name, description: description.slice(0, 200), ...(argumentHint ? { argumentHint } : {}) })) });
}
