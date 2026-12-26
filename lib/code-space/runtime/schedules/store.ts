import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ProviderIdSchema } from '@/lib/agent/providers/schema';
import { AutonomyLevelSchema } from '@/lib/code-space/domain';
import { projectStateBase, projectStatePath } from '@/lib/code-space/projectStateDir';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { withFileLock } from '@/lib/code-space/runtime/fileLock';
import { TimingSchema, type Timing } from './timing';

/**
 * A scheduled run: the same request a person could start by hand, on a timetable. One file per project, in the project's
 * state folder, so it sits with the project's other agent state and never in the repository. The file holds no API key:
 * a run takes its key from the server's settings when it starts.
 */

export const RUN_RESULTS = ['running', 'finished', 'stopped', 'failed', 'skipped', 'missed', 'unchanged'] as const;
export type ScheduleResult = (typeof RUN_RESULTS)[number];

export const MAX_NAME = 120;
export const MAX_PROMPT = 100_000;

const GoalSchema = z.object({ condition: z.string().trim().min(1).max(8_000), maxHours: z.number().min(0.05).max(2160).optional() }).strict();

/** The fields without their defaults. An edit uses these: a default filled in for a field that was not sent is a change nobody asked for. */
const Fields = {
  projectRoot: z.string().min(1).max(4_096),
  projectName: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(MAX_NAME),
  prompt: z.string().trim().min(1).max(MAX_PROMPT),
  mode: z.enum(['ask', 'plan', 'code']),
  autonomy: AutonomyLevelSchema,
  providerId: ProviderIdSchema,
  model: z.string().trim().max(200),
  goal: GoalSchema.optional(),
  timing: TimingSchema,
  onlyWhenChanged: z.boolean(),
  catchUp: z.boolean(),
  enabled: z.boolean(),
};

const InputShape = {
  ...Fields,
  mode: Fields.mode.default('code'),
  autonomy: Fields.autonomy.default('auto_safe_tools'),
  providerId: Fields.providerId.default('freerouter'),
  model: Fields.model.default(''),
  onlyWhenChanged: Fields.onlyWhenChanged.default(false),
  catchUp: Fields.catchUp.default(false),
  enabled: Fields.enabled.default(true),
};

/** What a person sends to make a schedule. Strict: an apiKey or endpoint field is refused, never stored. */
export const ScheduleInputSchema = z.object(InputShape).strict();
export type ScheduleInput = z.infer<typeof ScheduleInputSchema>;

/** What a person may change after a schedule is made. The project is fixed. */
/** An edit may send goal: null to clear the goal, which a plain optional field cannot do over JSON. */
export const SchedulePatchSchema = z
  .object(Fields)
  .omit({ projectRoot: true, projectName: true, goal: true })
  .partial()
  .extend({ goal: GoalSchema.nullable().optional() })
  .strict();

export const ScheduleRecordSchema = z
  .object({
    ...InputShape,
    id: z.string().min(1),
    createdAt: z.number(),
    updatedAt: z.number(),
    /** The moment the "every N minutes" count starts from. */
    anchorAt: z.number(),
    /** null when a one-off has run or passed. */
    nextRunAt: z.number().nullable(),
    lastFingerprint: z.string().optional(),
    lastRunAt: z.number().optional(),
    lastRunId: z.string().optional(),
    lastResult: z.enum(RUN_RESULTS).optional(),
    lastMessage: z.string().max(2_000).optional(),
    /** Occurrences in a row that failed after their retries. A finished or stopped run resets it. */
    failureStreak: z.number().int().min(0).optional(),
    /** Tries made for the occurrence that found no model reachable. Zero when the occurrence is not being retried. */
    retryAttempt: z.number().int().min(0).optional(),
    /** Set while a run is going: the process and token that claimed it, so a second server does not start it again. */
    activeOwner: z.string().optional(),
    activeRunId: z.string().optional(),
    activeSince: z.number().optional(),
  })
  .strict();
export type ScheduleRecord = z.infer<typeof ScheduleRecordSchema>;

/** The record as the page reads it: the claim token is the server's own business. */
export type ScheduleView = Omit<ScheduleRecord, 'activeOwner'> & { running: boolean };

const FileSchema = z.object({ version: z.literal(1), projectRoot: z.string(), schedules: z.array(ScheduleRecordSchema) });
type ScheduleFile = z.infer<typeof FileSchema>;

export function scheduleFile(projectRoot: string): string {
  return projectStatePath(projectRoot, 'schedules.json');
}

export function toView(record: ScheduleRecord): ScheduleView {
  const { activeOwner: _owner, ...rest } = record;
  return { ...rest, running: Boolean(record.activeOwner) };
}

async function readFile(projectRoot: string): Promise<ScheduleFile> {
  try {
    const parsed = FileSchema.safeParse(JSON.parse(await fs.readFile(scheduleFile(projectRoot), 'utf8')));
    if (parsed.success) return parsed.data;
  } catch {
    // A missing or damaged file reads as no schedules; the next save writes a clean one.
  }
  return { version: 1, projectRoot, schedules: [] };
}

export async function readProjectSchedules(projectRoot: string): Promise<ScheduleRecord[]> {
  return (await readFile(projectRoot)).schedules;
}

/** Every schedule of every project, found through each project's state folder. */
export async function listAllSchedules(): Promise<ScheduleRecord[]> {
  const folders = await fs.readdir(projectStateBase()).catch(() => [] as string[]);
  const files = await Promise.all(
    folders.map(async (folder) => {
      const file = path.join(projectStateBase(), folder, 'schedules.json');
      try {
        const parsed = FileSchema.safeParse(JSON.parse(await fs.readFile(file, 'utf8')));
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    }),
  );
  return files.flatMap((file) => file?.schedules ?? []);
}

/** The project a schedule belongs to, and the schedule. Null when no project holds that id. */
export async function findSchedule(id: string): Promise<ScheduleRecord | null> {
  return (await listAllSchedules()).find((record) => record.id === id) ?? null;
}

/**
 * Applies one change to a project's schedules under the file lock, so two requests (or two servers) cannot lose each
 * other's update. The change returns false to leave the record as it is. Returns the record after the change, or null
 * when the schedule does not exist.
 */
export async function mutateSchedule(projectRoot: string, id: string, change: (record: ScheduleRecord) => boolean | void): Promise<ScheduleRecord | null> {
  const file = scheduleFile(projectRoot);
  await fs.mkdir(path.dirname(file), { recursive: true });
  return withFileLock(file, async () => {
    const data = await readFile(projectRoot);
    const record = data.schedules.find((item) => item.id === id);
    if (!record) return null;
    const changed = change(record);
    if (changed === false) return record;
    record.updatedAt = Date.now();
    await writeFileAtomic(file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
    return record;
  });
}

/** Adds a schedule to a project. The record is built by the caller, so the caller decides its timing and first due time. */
export async function addSchedule(record: Omit<ScheduleRecord, 'id'>): Promise<ScheduleRecord> {
  const file = scheduleFile(record.projectRoot);
  await fs.mkdir(path.dirname(file), { recursive: true });
  return withFileLock(file, async () => {
    const data = await readFile(record.projectRoot);
    const created = { ...record, id: randomUUID() } as ScheduleRecord;
    data.schedules.push(created);
    await writeFileAtomic(file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
    return created;
  });
}

export async function removeSchedule(projectRoot: string, id: string): Promise<boolean> {
  const file = scheduleFile(projectRoot);
  await fs.mkdir(path.dirname(file), { recursive: true });
  return withFileLock(file, async () => {
    const data = await readFile(projectRoot);
    const before = data.schedules.length;
    data.schedules = data.schedules.filter((item) => item.id !== id);
    if (data.schedules.length === before) return false;
    await writeFileAtomic(file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
    return true;
  });
}

export type { Timing };

const INPUT_KEYS = Object.keys(InputShape) as Array<keyof ScheduleInput>;

/** The fields a person set, without the server's own bookkeeping, so an edit can be checked the same way a new schedule is. */
export function inputFields(record: ScheduleRecord): ScheduleInput {
  const input: Record<string, unknown> = {};
  for (const key of INPUT_KEYS) input[key] = record[key];
  return input as ScheduleInput;
}
