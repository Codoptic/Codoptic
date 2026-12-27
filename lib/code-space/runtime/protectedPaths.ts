/**
 * Files that shape every later run or the tools, so a change to one needs the user's approval even at full
 * access (audit SK-1). The agent could otherwise write its own instructions (AGENTS.md at any depth, .cursor/rules,
 * the skills folder, the MCP config) and have them trusted on the next run.
 *
 * Paths are project-relative with forward slashes. This is a name check, not a sandbox: it covers the edit tools,
 * and the shell policy separately asks about writes outside the project.
 */
const PROTECTED: RegExp[] = [
  // Instruction files the loader reads, at the root or in any folder (folder rules apply below them).
  /(^|\/)(AGENTS|CLAUDE|INSTRUCTIONS|PROJECT_RULES|AGENTS\.override)\.md$/i,
  // Cursor rules directory, and the project's own skill and hook folder.
  /(^|\/)\.cursor\/rules(\/|$)/i,
  /(^|\/)\.codoptic(\/|$)/i,
  // MCP server configuration: a new server runs a program on the user's machine.
  /(^|\/)\.?mcp\.json$/i,
  // Command hooks: a hook runs a program on every tool call once the user trusts it (audit H-02, T-H4).
  /(^|\/)\.agent\/hooks\.json$/i,
  // Git hooks run on the next commit, outside any sandbox, and the config can point git at a program (parity audit).
  /(^|\/)\.git\/(hooks(\/|$)|config$)/i,
];

/**
 * Codoptic's own trust and token state. Nothing the agent does may write these, at any autonomy level (audit C1 decision,
 * skills.md test 43). The edit tools refuse them outright; the shell policy denies them.
 */
const DENIED: RegExp[] = [
  /(^|\/)\.codoptic\/trust[^/]*$/i,
  /(^|\/)\.codoptic-cache(\/|$)/i,
  // What a goal is held to: the agent adds to it through the mission tool, and only the person loosens it.
  /(^|\/)\.codoptic\/missions(\/|$)/i,
];

export function isDeniedWritePath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  return DENIED.some((pattern) => pattern.test(normalized));
}

export function isProtectedWritePath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  return PROTECTED.some((pattern) => pattern.test(normalized));
}

/** Where an agent-written skill waits for a person to approve it. The loader skips this folder, so a skill here is neither live nor part of the trust unit. */
export const SKILL_QUARANTINE_DIR = '.codoptic/skills/_pending';

/**
 * A skill the agent writes goes to the quarantine folder, never into the live skills folder. Returns the message to give the model for a
 * write into `.codoptic/skills/<name>/...` that is not in quarantine, or null. The person approves or rejects each pending skill.
 */
export function liveSkillWriteRefusal(relativePath: string): string | null {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  const match = /(^|\/)\.codoptic\/skills\/([^/]+)(\/|$)/i.exec(normalized);
  if (!match) return null;
  const folder = match[2]!;
  // A file directly in the skills folder is not a skill; the underscore folders (quarantine) and dot folders are not live.
  if (match[3] !== '/' || folder.startsWith('_') || folder.startsWith('.')) return null;
  return `Refused: ${normalized} is a live skill, and the agent does not write live skills. Write it to ${SKILL_QUARANTINE_DIR}/${folder}/SKILL.md instead; a person reads it and approves or rejects it, and it goes live only then.`;
}

