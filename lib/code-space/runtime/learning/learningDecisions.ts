import { promises as fs } from 'node:fs';
import path from 'node:path';
import { redactSecretText } from '@/lib/security/secrets';
import { SKILL_NAME_PATTERN } from '../skillFormat';
import { PROJECT_SKILL_DIR } from '../skillLoader';
import { approvePendingSkill, rejectPendingSkill } from '../skillQuarantine';
import { applyMemoryProposal } from '../memoryManager';
import {
  buildSkillDocument,
  cleanText,
  MAX_LESSON_CHARS,
  MAX_LESSONS,
  MAX_MEMORY_PROPOSAL_CHARS,
  MAX_SKILL_BODY_CHARS,
  newId,
  rememberRejected,
  removeItem,
  updateLearningStore,
  type LearningItem,
} from './learningStore';

export type ItemDecision = { action: 'approve'; text?: string } | { action: 'reject' };
export type DecisionResult = { ok: true } | { ok: false; reason: string };

/**
 * A person's decision on one proposed item. Approve stores a lesson, or writes a skill draft into the skills quarantine
 * and approves it there, which is the path a skill the agent wrote takes. Reject remembers the item so it is never
 * proposed again. The text the person sends replaces the proposed text before it is stored.
 */
export async function decideProposalItem(root: string, proposalId: string, itemId: string, decision: ItemDecision): Promise<DecisionResult> {
  return updateLearningStore(root, async (store): Promise<DecisionResult> => {
    const proposal = store.proposals.find((candidate) => candidate.id === proposalId);
    const item = proposal?.items.find((candidate) => candidate.id === itemId);
    if (!proposal || !item) return { ok: false, reason: 'That proposal is no longer waiting. It may have been decided already.' };

    if (decision.action === 'reject') {
      removeItem(store, proposalId, itemId);
      rememberRejected(store, item.fingerprint);
      return { ok: true };
    }

    if (item.kind === 'lesson') {
      const text = cleanText(decision.text ?? item.text, MAX_LESSON_CHARS);
      if (!text) return { ok: false, reason: 'A lesson cannot be empty.' };
      if (store.lessons.length >= MAX_LESSONS) return { ok: false, reason: `There are ${MAX_LESSONS} approved lessons already. Delete one before approving another.` };
      const now = Date.now();
      store.lessons.push({ id: newId('lesson'), text, runId: proposal.runId, createdAt: now, updatedAt: now });
      // The proposed wording is retired as well, so an edited approval is not proposed again in its original form.
      rememberRejected(store, item.fingerprint);
      removeItem(store, proposalId, itemId);
      return { ok: true };
    }

    if (item.kind === 'memory') {
      // The person may edit the text first; an edit that is too long is refused, not cut, so they see what is saved.
      const content = decision.text === undefined ? item.content : redactSecretText(decision.text).replace(/\r\n?/g, '\n').trim();
      if (!content) return { ok: false, reason: 'A memory cannot be empty.' };
      if (content.length > MAX_MEMORY_PROPOSAL_CHARS) return { ok: false, reason: `A memory can be at most ${MAX_MEMORY_PROPOSAL_CHARS} characters.` };
      await applyMemoryProposal(root, { path: item.path, content, reason: item.reason });
      rememberRejected(store, item.fingerprint);
      removeItem(store, proposalId, itemId);
      return { ok: true };
    }

    const result = await approveSkill(root, item, decision.text);
    if (!result.ok) return result;
    removeItem(store, proposalId, itemId);
    return { ok: true };
  });
}

async function approveSkill(root: string, item: Extract<LearningItem, { kind: 'skill' }>, editedBody: string | undefined): Promise<DecisionResult> {
  if (!SKILL_NAME_PATTERN.test(item.name)) return { ok: false, reason: 'That is not a valid skill name.' };
  const body = editedBody === undefined ? item.body : redactSecretText(editedBody).replace(/\r\n?/g, '\n').trim().slice(0, MAX_SKILL_BODY_CHARS);
  const built = buildSkillDocument({ name: item.name, description: item.description, body });
  if (!built.ok) return { ok: false, reason: built.reason };

  // The draft is created in the quarantine folder with exclusive create. A folder that already holds this name belongs to
  // someone else's pending skill, so it is refused and never removed.
  const skillsDir = path.join(root, PROJECT_SKILL_DIR);
  for (const link of [path.join(root, '.codoptic'), skillsDir]) {
    if ((await fs.lstat(link).catch(() => null))?.isSymbolicLink()) return { ok: false, reason: `${link} is a symbolic link, so the skill is not written.` };
  }
  const pendingDir = path.join(skillsDir, '_pending');
  await fs.mkdir(pendingDir, { recursive: true });
  const folder = path.join(pendingDir, item.name);
  try {
    await fs.mkdir(folder);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { ok: false, reason: code === 'EEXIST' ? `A pending skill named "${item.name}" already exists. Decide it first.` : 'The skill draft could not be written.' };
  }
  try {
    await fs.writeFile(path.join(folder, 'SKILL.md'), built.content, { flag: 'wx', mode: 0o644 });
  } catch {
    await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
    return { ok: false, reason: 'The skill draft could not be written.' };
  }

  const approved = await approvePendingSkill(root, item.name);
  if (!approved.ok) {
    // The quarantine refused it (for example a live skill already has the name). The draft written here is removed; nothing else is touched.
    await rejectPendingSkill(root, item.name).catch(() => undefined);
    return { ok: false, reason: approved.reason };
  }
  return { ok: true };
}

