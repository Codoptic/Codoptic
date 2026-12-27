import { listCommandsForRun, userCommandsRoot, type CommandListing } from './customCommands';
import { InstructionLoader } from './instructionLoader';
import { resolveRunSkills } from './skillLoader';
import { listSkillCatalog } from './skills';

/** The commands and skills that can be called by name in a project, for the slash menus of the Mac and the phone. Names and hints only. */
export async function commandsForProject(root: string): Promise<{ commands: CommandListing[]; projectTrusted: boolean }> {
  const loaded = await new InstructionLoader().loadProjectInstructions(root);
  const projectTrusted = loaded.some((item) => item.trusted === true);
  const skills = listSkillCatalog('code', await resolveRunSkills(root, loaded)).map((entry) => ({ id: entry.id, description: entry.description, origin: entry.origin ?? ('builtin' as const), argumentHint: entry.argumentHint, modelOnly: entry.modelOnly }));
  return { commands: await listCommandsForRun({ projectRoot: root, projectTrusted, userRoot: userCommandsRoot(), skills }), projectTrusted };
}
