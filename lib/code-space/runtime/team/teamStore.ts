import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, openSync, closeSync, readFileSync, renameSync, rmSync, writeFileSync, fsyncSync } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';

/**
 * A team's record and mailbox, one file per conversation (and project folder). A team is the helpers one run started
 * together; its mail is what the helpers sent each other. The file is written whole or not at all, so a restart finds
 * either the last good copy or the new one. A conversation without a file loads as an empty team: nothing changes for it.
 */
export type TeamMode = 'team' | 'one_agent';
export type MailState = 'queued' | 'read' | 'undelivered';

export interface TeamMember {
  /** The helper's id on this run (h1, h2...). */
  helperId: string;
  role: string;
  /** The task-list items it claimed, and the files it named. */
  items: string[];
  files: string[];
  /** The helper that started this one, when another helper started it (its writer, say). Absent for one the lead started. */
  startedBy?: string;
}

export interface TeamRecord {
  /** The run that made the team. A later run of the same conversation starts a new team. Absent on a record written before this. */
  runId?: string;
  /** The plan's title; the card and the merge name the team by it. */
  title: string;
  mode: TeamMode;
  /** One short sentence: why this is a team, or why it is one agent. */
  reason: string;
  members: TeamMember[];
  startedAt: number;
  updatedAt: number;
}

export interface TeamMail {
  /** Unique within the conversation: m1, m2... */
  id: string;
  from: string;
  to: string;
  /** The full text. Never clipped: a message that is not read is still shown whole. */
  text: string;
  state: MailState;
  sentAt: number;
  readAt?: number;
}

export interface TeamFile {
  team?: TeamRecord;
  mail: TeamMail[];
}

const EMPTY = (): TeamFile => ({ mail: [] });

/** Whether team files are written in this process (tests write nothing unless CODOPTIC_STATE_DIR names a temporary folder). */
export const teamStoreOn = (): boolean => !(process.env.VITEST && !process.env.CODOPTIC_STATE_DIR);

/**
 * The lead's decision on a plan: a team, or one agent, with its reason and the plan's title. The decision is the model's own
 * judgement, sent as fields; nothing in the person's words is read for it.
 */
export function recordTeamDecision(root: string, key: string, decision: { team: boolean; reason: string; title: string; runId?: string }): void {
  if (!teamStoreOn()) return;
  tryUpdate(root, key, (data) => {
    const now = Date.now();
    // Another run of this conversation is another team: it starts with no members and its own start time. The same run keeps its
    // members. A record without a run id (written before runs were named) is kept as it is.
    const sameTeam = !data.team || data.team.runId === undefined || decision.runId === undefined || data.team.runId === decision.runId;
    data.team = {
      ...(decision.runId !== undefined ? { runId: decision.runId } : {}),
      title: decision.title,
      mode: decision.team ? 'team' : 'one_agent',
      reason: decision.reason,
      members: sameTeam ? data.team?.members ?? [] : [],
      startedAt: sameTeam ? data.team?.startedAt ?? now : now,
      updatedAt: now,
    };
  });
}

/** A record that cannot be written (a full disk) is left as it was: the plan and the helpers go on without it. */
function tryUpdate(root: string, key: string, change: (data: TeamFile) => void): void {
  try {
    updateTeam(root, key, change);
  } catch {
    // Nothing to do: the file holds the last copy that was saved.
  }
}

/** Adds a helper to the team of a conversation, when the lead decided on a team. Nothing is added to a plan that is one agent. */
export function recordTeamMember(root: string, key: string, member: TeamMember, runId?: string): void {
  if (!teamStoreOn()) return;
  tryUpdate(root, key, (data) => {
    // A helper of an older run is not a member of the team a later run started.
    if (!data.team || data.team.mode !== 'team' || (runId !== undefined && data.team.runId !== undefined && data.team.runId !== runId)) return;
    if (data.team.members.some((existing) => existing.helperId === member.helperId)) return;
    data.team.members.push(member);
    data.team.updatedAt = Date.now();
  });
}

/**
 * A claim (taken: true) puts the item on the helper's member; a release (taken: false) takes it off. Nothing else changes. A member
 * of another run, or of a team that is not one, is left as it is.
 */
export function recordTeamItem(root: string, key: string, helperId: string, itemId: string, taken: boolean, runId?: string): void {
  if (!teamStoreOn()) return;
  tryUpdate(root, key, (data) => {
    if (!data.team || data.team.mode !== 'team' || (runId !== undefined && data.team.runId !== undefined && data.team.runId !== runId)) return;
    const member = data.team.members.find((existing) => existing.helperId === helperId);
    if (!member) return;
    const has = member.items.includes(itemId);
    if (taken && !has) member.items.push(itemId);
    if (!taken && has) member.items = member.items.filter((existing) => existing !== itemId);
    data.team.updatedAt = Date.now();
  });
}

/** The file of one conversation in one project folder. `key` is the conversation's key (its session, or its run when it has none). */
export function teamFileOf(root: string, key: string): string {
  const digest = createHash('sha256').update(key).digest('hex').slice(0, 32);
  return projectStatePath(root, 'teams', `${digest}.json`);
}

/** Loads the team of a conversation. Missing or unreadable: an empty team, so an old conversation behaves as it did. */
export function loadTeam(root: string, key: string): TeamFile {
  try {
    const parsed = JSON.parse(readFileSync(teamFileOf(root, key), 'utf8')) as Partial<TeamFile>;
    if (!parsed || typeof parsed !== 'object') return EMPTY();
    return { ...(parsed.team ? { team: parsed.team } : {}), mail: Array.isArray(parsed.mail) ? parsed.mail : [] };
  } catch {
    return EMPTY();
  }
}

/** Writes the whole file to a temporary name, flushes it, then renames it over the old one. */
export function saveTeam(root: string, key: string, data: TeamFile): void {
  const file = teamFileOf(root, key);
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(data), 'utf8');
    const fd = openSync(temp, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Reads, changes and saves the conversation's team file in one step. Nothing else runs between the read and the save. */
export function updateTeam(root: string, key: string, change: (data: TeamFile) => void): TeamFile {
  const data = loadTeam(root, key);
  change(data);
  saveTeam(root, key, data);
  return data;
}
