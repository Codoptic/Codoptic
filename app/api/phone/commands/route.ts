import { commandsForProject } from '@/lib/code-space/runtime/projectCommands';
import { phoneProjects } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The commands and skills that can be called with / in one of the phone's projects. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const id = new URL(req.url).searchParams.get('project') ?? '';
  const project = (await phoneProjects()).find((item) => item.id === id);
  if (!project) return Response.json({ error: { message: 'That project is no longer on this Mac.' } }, { status: 404 });
  const { commands } = await commandsForProject(project.root);
  return Response.json({ commands: commands.map(({ name, description, argumentHint }) => ({ name, description: description.slice(0, 200), ...(argumentHint ? { argumentHint } : {}) })) });
}
