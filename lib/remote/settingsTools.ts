import { readPlugins, revokePlugin } from '@/lib/code-space/runtime/mcp/plugins';
import { serverStatuses, type ServerStatus } from '@/lib/code-space/runtime/mcp/serverStatus';
import { setUserServerDisabled, USER_MCP_FILE } from '@/lib/code-space/runtime/mcp/userServers';
import { listPendingSkills, rejectPendingSkill } from '@/lib/code-space/runtime/skillQuarantine';
import { processShared } from '@/lib/processShared';
import { phoneProjects, projectOf } from './actions';
import type { ActResult, PhoneProject } from './types';

/**
 * Skills, plugins and tool servers on the phone: see them, turn a server or plugin off, turn a user's server back on, and
 * decline a pending skill. Turning something ON that runs code, and approving a skill or plugin, are done on the Mac, where
 * what it runs can be read. Adding a new server or plugin is done on the Mac too.
 */

const WORDS: Record<ServerStatus['state'], string> = {
  off: 'Off',
  needs_approval: 'Waits for approval on your Mac',
  untrusted_folder: 'Waits for this folder to be trusted on your Mac',
  needs_sign_in: 'Needs a sign-in on your Mac',
  connected: 'Connected',
  failed: 'Could not connect',
  not_checked: 'Not checked yet',
};

export interface ToolsView {
  project: PhoneProject | null;
  projects: PhoneProject[];
  servers: Array<{ name: string; on: boolean; canToggle: boolean; said: string }>;
  plugins: Array<{ name: string; on: boolean; skills: number; commands: number; said: string }>;
  pending: Array<{ name: string; description: string }>;
}

/** Last Check result, so a later read can show Connected or Failed without starting a server again. */
const checked = processShared('phone.toolsCheck', () => new Map<string, { at: number; servers: ToolsView['servers'] }>());
const CHECK_FRESH_MS = 60_000;

async function projectFor(id: string | null) {
  const projects = await phoneProjects();
  if (!projects.length) return null;
  return id ? await projectOf(id) : projects[0]!;
}

/** The tools of one project on this Mac. `project` names it; without one, the most recent project is used. */
export async function toolsView(id: string | null, start = false): Promise<ToolsView> {
  const projects = (await phoneProjects()).map(({ id: pid, name, folder }) => ({ id: pid, name, folder }));
  const chosen = await projectFor(id);
  if (!chosen) return { project: null, projects, servers: [], plugins: [], pending: [] };
  const remembered = !start ? checked.get(chosen.id) : undefined;
  const fresh = remembered && Date.now() - remembered.at < CHECK_FRESH_MS ? remembered.servers : null;
  const [status, plugins, pending] = await Promise.all([
    fresh ? Promise.resolve({ servers: [] as Awaited<ReturnType<typeof serverStatuses>>['servers'] }) : serverStatuses(chosen.root, { start }),
    readPlugins(chosen.root),
    listPendingSkills(chosen.root),
  ]);
  const servers = fresh ?? status.servers.map((server) => ({
    name: server.name,
    on: !server.disabled,
    canToggle: server.scope === 'user',
    said: server.disabled ? 'Off' : WORDS[server.state],
  }));
  if (start) checked.set(chosen.id, { at: Date.now(), servers });
  return {
    project: { id: chosen.id, name: chosen.name, folder: chosen.folder },
    projects,
    servers,
    plugins: plugins.map(({ report }) => ({
      name: report.name,
      on: report.approved,
      skills: report.skills.length,
      commands: report.commands.length,
      said: report.approved ? 'On' : 'Off. Approve it on your Mac to use it.',
    })),
    pending: pending.skills.map((skill) => ({ name: skill.name, description: skill.description })),
  };
}

/** A switch from the phone. Only turning something off, or back on when it is already approved, can be done here. */
export async function setServerFromPhone(projectId: string | null, name: string, on: boolean): Promise<ActResult> {
  const chosen = await projectFor(projectId);
  if (!chosen) return { ok: false, code: 'gone', said: 'That project is no longer on this Mac.' };
  const server = (await serverStatuses(chosen.root)).servers.find((item) => item.name === name);
  if (!server) return { ok: false, code: 'gone', said: 'That tool server is no longer listed.' };
  if (server.scope !== 'user') return { ok: false, code: 'at_mac', said: 'This one is set up with its plugin or project. Change it on your Mac.' };
  if (on && (server.state === 'needs_approval' || server.state === 'untrusted_folder')) return { ok: false, code: 'at_mac', said: `${WORDS[server.state]}. Turn it on at your Mac, where you can read what it runs.` };
  await setUserServerDisabled(USER_MCP_FILE(), name, !on);
  checked.delete(chosen.id);
  return { ok: true, said: on ? `${name} is on.` : `${name} is off.` };
}

/** Turns a plugin off. Turning one on means approving what it runs, which is done on the Mac. */
export async function setPluginFromPhone(projectId: string | null, name: string, on: boolean): Promise<ActResult> {
  if (on) return { ok: false, code: 'at_mac', said: 'Approve a plugin on your Mac, where you can read what it runs.' };
  const chosen = await projectFor(projectId);
  if (!chosen) return { ok: false, code: 'gone', said: 'That project is no longer on this Mac.' };
  const result = await revokePlugin(chosen.root, name);
  return result.ok ? { ok: true, said: `${name} is off.` } : { ok: false, code: result.code === 'plugin_missing' ? 'gone' : 'not_possible', said: result.reason };
}

/** Starts the approved servers again, the same check the Mac's tool-server list runs. */
export async function checkServersFromPhone(projectId: string | null): Promise<ActResult> {
  const chosen = await projectFor(projectId);
  if (!chosen) return { ok: false, code: 'gone', said: 'That project is no longer on this Mac.' };
  await toolsView(chosen.id, true);
  return { ok: true, said: 'Checked each tool server.' };
}

/** Declining a pending skill removes it. Approving one is done on the Mac. */
export async function decideSkillFromPhone(projectId: string | null, name: string, decision: 'approve' | 'reject'): Promise<ActResult> {
  if (decision === 'approve') return { ok: false, code: 'at_mac', said: 'Approve a skill on your Mac, where you can read it first.' };
  const chosen = await projectFor(projectId);
  if (!chosen) return { ok: false, code: 'gone', said: 'That project is no longer on this Mac.' };
  const result = await rejectPendingSkill(chosen.root, name);
  return result.ok ? { ok: true, said: `${name} is declined and removed.` } : { ok: false, code: 'gone', said: result.reason ?? 'That skill is no longer waiting.' };
}
