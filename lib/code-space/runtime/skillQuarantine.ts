import { promises as fs } from 'node:fs';
import path from 'node:path';
import { InstructionLoader } from './instructionLoader';
import { SKILL_QUARANTINE_DIR } from './protectedPaths';
import { SKILL_NAME_PATTERN } from './skillFormat';
import { PROJECT_SKILL_DIR, scanPendingSkills } from './skillLoader';
import { fileDigest, grantWorkspaceTrust, instructionHash } from './workspaceTrust';

/**
 * Skills the agent wrote wait in `.codoptic/skills/_pending/<name>/`, outside the trust unit, until a person approves or rejects each
 * one (QA pass 3 X-08). Only the routes behind the approval authority call approve and reject, so the agent cannot approve its own skill.
 */
export interface PendingSkill {
  name: string;
  description: string;
  /** The skill file's text, as written. */
  content: string;
  path: string;
}

export interface PendingSkillList {
  skills: PendingSkill[];
  /** Folders in quarantine that are not valid skills, each with the reason, so the person can reject them. */
  problems: string[];
}

export async function listPendingSkills(root: string): Promise<PendingSkillList> {
  const scan = await scanPendingSkills(root);
  return {
    skills: scan.files.map((file) => ({ name: file.id, description: file.description, content: file.content, path: file.path })),
    problems: scan.findings,
  };
}

export type QuarantineResult = { ok: true; trustKept?: boolean } | { ok: false; reason: string };

const pendingFolder = (root: string, name: string) => path.join(root, SKILL_QUARANTINE_DIR, name);

async function isRealFolder(target: string): Promise<boolean> {
  try {
    return (await fs.lstat(target)).isDirectory();
  } catch {
    return false;
  }
}

/** Moves a pending skill into the live skills folder. Everything is checked again at the moment of approval, not only when it was listed. */
export async function approvePendingSkill(root: string, name: string): Promise<QuarantineResult> {
  if (!SKILL_NAME_PATTERN.test(name)) return { ok: false, reason: 'That is not a valid skill name.' };
  const scan = await scanPendingSkills(root);
  if (!scan.files.some((file) => file.id === name)) {
    return { ok: false, reason: `The pending skill "${name}" is not valid or is gone${scan.findings.length ? `: ${scan.findings.filter((item) => item.includes(`/${name}`)).join('; ') || 'see the list of problems'}` : ''}.` };
  }
  const live = path.join(root, PROJECT_SKILL_DIR, name);
  if (await fs.lstat(live).then(() => true, () => false)) {
    return { ok: false, reason: `A skill named "${name}" is already live. Reject this one, or remove the live one first.` };
  }
  // Whether everything else in the instruction set was already trusted, so approving this one skill is not also approving a change elsewhere.
  const before = await new InstructionLoader().loadProjectInstructions(root);
  const trustedBefore = before.length > 0 && before.every((item) => item.trusted === true);
  await fs.rename(pendingFolder(root, name), live);
  if (!trustedBefore) return { ok: true, trustKept: false };
  // The set was trusted and the person has just read and approved the one new file, so the unit's trust moves with it. Any other change
  // would have made the set untrusted before, and then the normal trust question covers it.
  const after = await new InstructionLoader().loadProjectInstructions(root);
  const files = Object.fromEntries(after.map((item) => [item.path, fileDigest(item)]));
  await grantWorkspaceTrust(root, instructionHash(after), files);
  return { ok: true, trustKept: true };
}

export async function rejectPendingSkill(root: string, name: string): Promise<QuarantineResult> {
  if (!SKILL_NAME_PATTERN.test(name)) return { ok: false, reason: 'That is not a valid skill name.' };
  const folder = pendingFolder(root, name);
  if (!(await isRealFolder(folder))) return { ok: false, reason: `There is no pending skill named "${name}".` };
  await fs.rm(folder, { recursive: true, force: true });
  return { ok: true };
}
