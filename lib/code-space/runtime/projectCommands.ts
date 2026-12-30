import { listCommandsForRun, userCommandsRoot, type CommandListing } from './customCommands';
import { mcpWorkspaceTrusted } from './mcp/runtime';
import { listServerPrompts } from './mcp/serverPrompts';
import { InstructionLoader } from './instructionLoader';
import { resolveRunSkills } from './skillLoader';
import { listSkillCatalog } from './skills';
import { resolveWorkflows, userWorkflowsRoot, workflowListings } from './workflows/workflowFiles';

/** The commands and skills that can be called by name in a project, for the slash menus of the Mac and the phone. Names and hints only. */
export async function commandsForProject(root: string): Promise<{ commands: CommandListing[]; projectTrusted: boolean }> {
  const loaded = await new InstructionLoader().loadProjectInstructions(root);
  const projectTrusted = loaded.some((item) => item.trusted === true);
  const skills = listSkillCatalog('code', await resolveRunSkills(root, loaded)).map((entry) => ({ id: entry.id, description: entry.description, origin: entry.origin ?? ('builtin' as const), argumentHint: entry.argumentHint, modelOnly: entry.modelOnly }));
  const commands = await listCommandsForRun({ projectRoot: root, projectTrusted, userRoot: userCommandsRoot(), skills });
  // Prompts of approved servers that a run has already connected: `/server:prompt`. A name a command already uses is left to the command.
  const taken = new Set(commands.map((command) => command.name));
  const served = (await listServerPrompts(root, mcpWorkspaceTrusted(loaded)).catch(() => []))
    .map((item) => ({ name: `${item.server}:${item.name}`, description: `${item.server} server: ${item.description || item.name}`, ...(item.arguments.length ? { argumentHint: item.arguments.map((argument) => `${argument}=…`).join(' ') } : {}), origin: 'mcp' as const }))
    .filter((item) => !taken.has(item.name));
  // Saved workflows: `/<name>` runs one, and `/workflows` lists them. A command of the same name is used instead.
  const workflows = await resolveWorkflows({ projectRoot: root, projectTrusted, userRoot: userWorkflowsRoot() }).catch(() => ({ workflows: [], findings: [] }));
  const takenNow = new Set([...taken, ...served.map((item) => item.name)]);
  const flows = workflowListings(workflows.workflows, takenNow);
  return { commands: [...commands, ...served, ...flows], projectTrusted };
}
